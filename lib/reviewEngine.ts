import { randomUUID } from "node:crypto";
import type {
  BasePending,
  BaseSnapshot,
  Id,
  Lease,
  RestoreResult,
  ReviewContext,
  ReviewState,
  Settings,
  SuspiciousAction,
  Verdict
} from "./types.js";
import { db } from "./host.js";
import * as audit from "./audit.js";
import * as classifier from "./classifier.js";
import * as locks from "./locks.js";
import * as settings from "./settings.js";
import { createPoller, type Poller } from "./util.js";

const MAX_RETRIES = 1;

export interface ReviewAdapter<
  TKey,
  TState extends ReviewState,
  TSnapshot extends BaseSnapshot,
  TPending extends BasePending
> {
  label: string;
  dueKey: string;
  validActions: readonly string[];
  parseMember(member: string): TKey | null;
  memberOf(key: TKey): string;
  lockName(key: TKey): string;
  stateKey(key: TKey): string;
  saveState(key: TKey, value: TState): Promise<void>;
  clearLocked(key: TKey, removePending?: boolean): Promise<void>;
  current(key: TKey): Promise<TSnapshot | null>;
  isEmpty?(snapshot: TSnapshot): boolean;
  isExempt(snapshot: TSnapshot, state: TState, config: Settings): Promise<boolean>;
  buildContext(snapshot: TSnapshot): Promise<ReviewContext>;
  suspiciousAction(config: Settings): SuspiciousAction;
  rescheduleLocked(
    key: TKey,
    snapshot: TSnapshot,
    prevState: TState,
    config: Settings
  ): Promise<void>;
  rescheduleFromPendingLocked(
    key: TKey,
    snapshot: TSnapshot,
    record: TPending,
    config: Settings
  ): Promise<void>;
  toPending(snapshot: TSnapshot, state: TState, verdict: Verdict, ts: number): TPending;
  getPending(key: TKey): Promise<TPending | null>;
  putPending(record: TPending): Promise<void>;
  restoreLocked(
    record: TPending,
    actorUid: Id,
    config: Settings
  ): Promise<RestoreResult<TSnapshot>>;
  applyRestored(record: TPending, snapshot: TSnapshot): void;
  canAct(actorUid: Id, snapshot: TSnapshot): Promise<boolean>;
  executeNonRollback(action: string, key: TKey, record: TPending, actorUid: Id): Promise<void>;
  mapRestoreError(reason: string): string;
  auditBase(record: TPending | (TSnapshot & Partial<Verdict>)): Record<string, unknown>;
  notifyPending(record: TPending): Promise<void>;
}

export interface ReviewEngine<TKey, TState extends ReviewState> extends Poller {
  state(key: TKey): Promise<TState | null>;
  processMember(member: string, config: Settings): Promise<void>;
  act(key: TKey, action: string, actorUid: Id, revision: unknown): Promise<void>;
}

export function createReviewEngine<
  TKey,
  TState extends ReviewState,
  TSnapshot extends BaseSnapshot,
  TPending extends BasePending
>(adapter: ReviewAdapter<TKey, TState, TSnapshot, TPending>): ReviewEngine<TKey, TState> {
  async function readState(key: TKey): Promise<TState | null> {
    const raw = await db.get(adapter.stateKey(key));
    return raw ? (JSON.parse(raw) as TState) : null;
  }

  async function claim(
    key: TKey,
    config: Settings
  ): Promise<{ snapshot: TSnapshot; state: TState; token: string } | null> {
    return await locks.withLock(adapter.lockName(key), async (lease: Lease) => {
      const st = await readState(key);
      const due = await db.sortedSetScore(adapter.dueKey, adapter.memberOf(key));
      const now = Date.now();
      if (
        !st ||
        due === null ||
        Number(due) > now ||
        st.due > now ||
        (st.claim?.until ?? 0) > now
      ) {
        return null;
      }
      const snapshot = await adapter.current(key);
      await lease.assertOwned();
      if (
        !snapshot ||
        adapter.isEmpty?.(snapshot) ||
        (await adapter.isExempt(snapshot, st, config))
      ) {
        await adapter.clearLocked(key, true);
        return null;
      }
      const token = randomUUID();
      st.claim = { token, until: now + Math.max(60_000, config.timeoutMs * 2 + 30_000) };
      await db.set(adapter.stateKey(key), JSON.stringify(st));
      return { snapshot, state: st, token };
    });
  }

  async function finish(
    key: TKey,
    claimedSnapshot: TSnapshot,
    claimedState: TState,
    token: string,
    verdict: Verdict,
    config: Settings
  ): Promise<void> {
    await locks.withLock(adapter.lockName(key), async (lease: Lease) => {
      const st = await readState(key);
      if (!st || st.generation !== claimedState.generation || st.claim?.token !== token) return;

      const snapshot = await adapter.current(key);
      await lease.assertOwned();
      if (!snapshot || adapter.isEmpty?.(snapshot)) {
        await adapter.clearLocked(key, true);
        return;
      }
      if (snapshot.revision !== claimedSnapshot.revision) {
        await adapter.rescheduleLocked(key, snapshot, st, config);
        return;
      }

      if (verdict.verdict === "ERROR" && st.retries < MAX_RETRIES) {
        st.retries += 1;
        st.due = Date.now() + Math.max(5000, config.debounceSeconds * 1000) * 2 ** (st.retries - 1);
        delete st.claim;
        await adapter.saveState(key, st);
        await audit.record({
          ...adapter.auditBase({ ...claimedSnapshot, ...verdict }),
          action: "retry"
        });
        return;
      }

      const entry = adapter.toPending(claimedSnapshot, claimedState, verdict, Date.now());
      if (verdict.verdict === "NORMAL") {
        await adapter.clearLocked(key, true);
        await audit.record({ ...adapter.auditBase(entry), action: "allow" });
        return;
      }

      const shouldRollback =
        verdict.verdict === "ABNORMAL" ||
        (verdict.verdict === "SUSPICIOUS" && adapter.suspiciousAction(config) === "rollback");

      if (shouldRollback) {
        const result = await adapter.restoreLocked(entry, config.reviewerUid, config);
        if (result.reason === "stale-edit") {
          if (result.snapshot && !adapter.isEmpty?.(result.snapshot)) {
            await adapter.rescheduleLocked(key, result.snapshot, st, config);
          } else {
            await adapter.clearLocked(key, true);
          }
          return;
        }
        if (result.restored && verdict.verdict === "ABNORMAL") {
          await adapter.clearLocked(key, true);
          return;
        }
        if (result.restored) {
          entry.reviewedRevision = entry.revision;
          adapter.applyRestored(entry, result.snapshot);
          entry.rolledBack = true;
        } else {
          entry.rollbackFailure = result.reason;
        }
      }

      await lease.assertOwned();
      await adapter.putPending(entry);
      await adapter.clearLocked(key);
      await audit.record({ ...adapter.auditBase(entry), action: "pending" });
      await adapter.notifyPending(entry);
    });
  }

  async function processMember(member: string, config: Settings): Promise<void> {
    const key = adapter.parseMember(member);
    if (key === null) return;
    const claimed = await claim(key, config);
    if (!claimed) return;
    let verdict: Verdict;
    try {
      const ctx = await adapter.buildContext(claimed.snapshot);
      // Persist the sole retry/backoff here instead of also retrying inside the provider call.
      verdict = await classifier.classify(ctx, config, { edit: false });
    } catch {
      verdict = {
        verdict: "ERROR",
        score: 0,
        reasons: ["AI review unavailable"],
        categories: [],
        model: config.model
      };
    }
    await finish(key, claimed.snapshot, claimed.state, claimed.token, verdict, config);
  }

  async function act(key: TKey, action: string, actorUid: Id, revision: unknown): Promise<void> {
    if (!adapter.validActions.includes(action) || typeof revision !== "string" || !revision) {
      throw new Error("[[error:invalid-data]]");
    }
    const config = await settings.load();
    await locks.withLock(adapter.lockName(key), async (lease: Lease) => {
      const record = await adapter.getPending(key);
      const snapshot = await adapter.current(key);
      if (!record || !snapshot) throw new Error("[[ai-review:stale-edit]]");
      if (!(await adapter.canAct(actorUid, snapshot))) {
        throw new Error("[[error:no-privileges]]");
      }

      const queued = await readState(key);
      if (record.revision !== revision || record.revision !== snapshot.revision || queued) {
        if (!queued && record.revision !== snapshot.revision && !adapter.isEmpty?.(snapshot)) {
          await adapter.rescheduleFromPendingLocked(key, snapshot, record, config);
        }
        throw new Error("[[ai-review:stale-edit]]");
      }
      await lease.assertOwned();

      if (action === "rollback" && !record.rolledBack) {
        const result = await adapter.restoreLocked(record, actorUid, config);
        if (!result.restored) {
          if (
            result.reason === "stale-edit" &&
            result.snapshot &&
            !adapter.isEmpty?.(result.snapshot)
          ) {
            await adapter.rescheduleFromPendingLocked(key, result.snapshot, record, config);
          }
          throw new Error(adapter.mapRestoreError(result.reason));
        }
      } else {
        // Revalidate immediately before destructive native moderation calls.
        if ((await adapter.current(key))?.revision !== record.revision) {
          throw new Error("[[ai-review:stale-edit]]");
        }
        await adapter.executeNonRollback(action, key, record, actorUid);
      }

      await lease.assertOwned();
      await adapter.clearLocked(key, true);
    });
  }

  const poller = createPoller(adapter.dueKey, processMember, adapter.label);
  return { state: readState, processMember, act, ...poller };
}
