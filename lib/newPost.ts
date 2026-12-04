import { randomUUID } from "node:crypto";
import type {
  Id,
  PostInput,
  QueueActionPayload,
  QueueItem,
  QueuePayload,
  RemotePost,
  Settings,
  Verdict
} from "./types.js";
import { cache, db, nconf, posts, topics, winston } from "./host.js";
import * as audit from "./audit.js";
import * as classifier from "./classifier.js";
import * as locks from "./locks.js";
import * as scope from "./scope.js";
import * as settingsStore from "./settings.js";
import { createPoller, escapeHtml, fresh } from "./util.js";

const DUE = "ai-review:queue:due";
const stateKey = (id: Id) => `ai-review:queue:state:${id}`;
const queueKey = (id: Id) => `post:queue:${id}`;

interface QueueReviewState {
  claim?: { token: string; until: number };
}

const pendingMeta = new WeakMap<PostInput, { nativeQueue: boolean }>();
const remoteTopicIds = new WeakMap<PostInput, string>();
const automatedActions = new Set<string>();

function hasReviewableText(data: PostInput | undefined): boolean {
  if (!data) return false;
  if (data.crosspostCid !== undefined) return true;
  return [data.title, data.sourceContent, data.content].some(
    (value) => typeof value === "string" && value.trim().length > 0
  );
}

async function resolveCid(data: PostInput): Promise<Id | undefined> {
  return (
    data.crosspostCid ??
    data.cid ??
    (data.tid ? await topics.getTopicField(data.tid, "cid") : undefined)
  );
}

async function needsReview(uid: Id, data: PostInput, settings: Settings): Promise<boolean> {
  if (scope.remote(uid) && !settings.reviewRemote) return false;
  return !(await scope.exempt(uid, await resolveCid(data), settings));
}

async function readState(id: Id): Promise<QueueReviewState | null> {
  const raw = await db.get(stateKey(id));
  return raw ? (JSON.parse(raw) as QueueReviewState) : null;
}

async function clearTask(id: Id): Promise<void> {
  await db.sortedSetRemove(DUE, id);
  await db.delete(stateKey(id));
}

function parseVerdict(value: unknown): Verdict | null {
  try {
    const res = (typeof value === "string" ? JSON.parse(value) : value) as Partial<Verdict> | null;
    return res &&
      typeof res.verdict === "string" &&
      ["NORMAL", "SUSPICIOUS", "ABNORMAL", "ERROR"].includes(res.verdict) &&
      Array.isArray(res.reasons) &&
      res.reasons.every((r) => typeof r === "string")
      ? (res as Verdict)
      : null;
  } catch {
    return null;
  }
}

export async function shouldQueue<T extends QueuePayload>(payload: T): Promise<T> {
  // Composer pre-flight checks fire this hook with empty content; never enqueue blank probes.
  if (!hasReviewableText(payload.data)) return payload;
  const settings = await settingsStore.load();
  const reviewRequired = await needsReview(payload.uid, payload.data, settings).catch(() => true);
  if (!reviewRequired) return payload;
  pendingMeta.set(payload.data, { nativeQueue: Boolean(payload.shouldQueue) });
  payload.shouldQueue = true;
  return payload;
}

export async function save<T extends QueuePayload>(payload: T): Promise<T> {
  let meta = pendingMeta.get(payload.data);
  if (!meta && scope.remote(payload.uid)) {
    const settings = await settingsStore.load();
    if (await needsReview(payload.uid, payload.data, settings).catch(() => true)) {
      // Federation's blocklist can call addToQueue without shouldQueue; preserve manual review.
      meta = { nativeQueue: true };
    }
  }
  if (meta) {
    payload.aiReviewPending = "1";
    if (meta.nativeQueue) payload.aiReviewNativeQueue = "1";
  }
  if (remoteTopicIds.has(payload.data)) {
    payload.aiReviewRemoteTid = remoteTopicIds.get(payload.data);
  }
  return payload;
}

export async function get<T extends { posts: QueueItem[] }>(payload: T): Promise<T> {
  for (const post of payload.posts) {
    const result = parseVerdict(post.aiReview);
    if (result) {
      post.aiReview = result;
      // Alter display HTML only, never rawContent (the editor/approval source).
      const items = result.reasons.map((r) => `<li>${escapeHtml(r, true)}</li>`).join("");
      post.data.content = `<aside class="border rounded p-3 mb-3" aria-label="AI Review"><strong>AI: ${escapeHtml(result.verdict, true)}</strong> · ${escapeHtml(result.score, true)}<ul class="mb-0">${items}</ul></aside>${post.data.content || ""}`;
    } else if (post.aiReviewPending === "1") {
      post.data.content = `<aside class="border rounded p-3 mb-3" aria-label="AI Review"><strong>AI: PENDING</strong></aside>${post.data.content || ""}`;
    }
  }
  return payload;
}

async function remote<T extends RemotePost>(data: T, isTopic: boolean): Promise<T> {
  if (data.fromQueue || !scope.remote(data.uid)) return data;
  const settings = await settingsStore.load();
  if (!(await needsReview(data.uid, data, settings).catch(() => true))) return data;
  const queuedItem = { ...data };
  // Queue type detection treats any tid as a reply; stash remote topic URI on the envelope.
  if (isTopic) {
    if (data.tid) remoteTopicIds.set(queuedItem, String(data.tid));
    delete queuedItem.tid;
  }
  pendingMeta.set(queuedItem, { nativeQueue: false });
  await posts.addToQueue(queuedItem);
  // Abort remote import after durable enqueue; Notes.assert catches this control-flow error.
  throw new Error("[[ai-review:queued]]");
}

export async function queued({ id, aiReviewPending }: QueueItem): Promise<void> {
  if (!id || aiReviewPending !== "1") return;
  await locks.withLock(`queue:${id}`, async () => {
    await db.set(stateKey(id), JSON.stringify({}));
    await db.sortedSetAdd(DUE, Date.now(), id);
  });
  if (nconf.get("isPrimary")) {
    setImmediate(() => {
      poller.tick().catch(() => winston.warn("[ai-review] Post queue review failed"));
    });
  }
}

async function queueAction({ data }: QueueActionPayload, action: string): Promise<void> {
  if (data?.id) {
    const id = String(data.id);
    if (automatedActions.has(id)) return;
    await locks.withLock(`queue:${id}`, () => clearTask(id)).catch(() => {});
  }
  const result = parseVerdict(data?.aiReview);
  if (result) {
    await audit.record({
      ...result,
      uid: data.uid,
      pid: data.pid || "",
      queueId: data.id,
      kind: "new",
      action,
      actorUid: 0
    });
  }
}

export async function prepareQueue<T extends QueueActionPayload>(payload: T): Promise<T> {
  const item = payload.data;
  if (item.type === "topic" && scope.remote(item.uid) && item.aiReviewRemoteTid) {
    item.data.tid = item.aiReviewRemoteTid;
  }
  return payload;
}

async function persistVerdict(id: Id, result: Verdict): Promise<void> {
  await db.setObjectField(queueKey(id), "aiReview", JSON.stringify(result));
  if (db.deleteObjectField) {
    await db.deleteObjectField(queueKey(id), "aiReviewPending");
  } else {
    await db.setObjectField(queueKey(id), "aiReviewPending", "0");
  }
  fresh(queueKey(id));
  cache.del("post-queue");
}

async function runAutomated<T>(id: Id, fn: () => Promise<T>): Promise<T> {
  const key = String(id);
  automatedActions.add(key);
  try {
    return await fn();
  } finally {
    automatedActions.delete(key);
  }
}

async function processQueueItem(id: Id, settings: Settings): Promise<void> {
  const claimed = await locks.withLock(`queue:${id}`, async (lease) => {
    const state = await readState(id);
    const due = await db.sortedSetScore(DUE, id);
    const now = Date.now();
    if (!state || due === null || Number(due) > now || (state.claim?.until ?? 0) > now) return null;
    fresh(queueKey(id));
    const item = await posts.getFromQueue(id);
    await lease.assertOwned();
    if (!item || item.aiReviewPending !== "1") {
      await clearTask(id);
      return null;
    }
    const token = randomUUID();
    state.claim = { token, until: now + Math.max(60_000, settings.timeoutMs * 2 + 30_000) };
    await db.set(stateKey(id), JSON.stringify(state));
    return { item, token };
  });
  if (!claimed) return;

  const { item, token } = claimed;
  let cid = String(item.data.crosspostCid ?? item.data.cid ?? "");
  let result: Verdict;
  try {
    const resolvedCid = await resolveCid(item.data);
    cid = String(resolvedCid ?? "");
    if (await scope.exempt(item.uid, resolvedCid, settings)) {
      result = { verdict: "NORMAL", score: 0, reasons: [], categories: [], model: settings.model };
    } else {
      const ctx = await scope.context(item.uid, { ...item.data, cid: resolvedCid });
      cid = String(ctx.cid ?? "");
      result = await classifier.classify(ctx, settings);
    }
  } catch {
    result = {
      verdict: "ERROR",
      score: 0,
      reasons: ["Review unavailable; manual review required."],
      categories: [],
      model: settings.model
    };
  }

  await locks.withLock(`queue:${id}`, async (lease) => {
    const state = await readState(id);
    if (!state || state.claim?.token !== token) return;
    fresh(queueKey(id));
    const current = await posts.getFromQueue(id);
    await lease.assertOwned();
    if (!current || current.aiReviewPending !== "1") {
      await clearTask(id);
      return;
    }

    const baseAudit = { ...result, uid: current.uid, cid, queueId: id, kind: "new", actorUid: 0 };
    if (result.verdict === "NORMAL") {
      if (current.aiReviewNativeQueue === "1") {
        await persistVerdict(id, result);
        await clearTask(id);
        await audit.record({ ...baseAudit, pid: current.data?.pid || "", action: "allow" });
      } else {
        await runAutomated(id, async () => {
          const submitted = await posts.submitFromQueue(id);
          await clearTask(id);
          await audit.record({
            ...baseAudit,
            pid: submitted?.pid || current.data?.pid || "",
            action: "allow"
          });
        });
      }
      return;
    }
    if (result.verdict === "ABNORMAL") {
      await runAutomated(id, async () => {
        await posts.removeFromQueue(id);
        await clearTask(id);
        await audit.record({ ...baseAudit, pid: current.data?.pid || "", action: "reject" });
      });
      return;
    }
    await persistVerdict(id, result);
    await clearTask(id);
    await audit.record({ ...baseAudit, pid: current.data?.pid || "", action: "queue" });
  });
}

const poller = createPoller(DUE, processQueueItem, "Post queue review");
export const { tick, start, stop } = poller;
export const remoteTopic = <T extends RemotePost>(data: T): Promise<T> => remote(data, true);
export const remoteReply = <T extends RemotePost>(data: T): Promise<T> => remote(data, false);
export const approved = (payload: QueueActionPayload): Promise<void> =>
  queueAction(payload, "approve");
export const removed = (payload: QueueActionPayload): Promise<void> =>
  queueAction(payload, "remove");
