import { randomUUID } from "node:crypto";
import type {
  Id,
  PendingProfileRecord,
  ProfileField,
  ProfileRestoreReason,
  ProfileSnapshot,
  ProfileState,
  ProfileUpdateHook,
  RestoreResult,
  Settings
} from "./types.js";
import { db, notifications, user, winston } from "./host.js";
import * as audit from "./audit.js";
import * as locks from "./locks.js";
import { createReviewEngine } from "./reviewEngine.js";
import * as scope from "./scope.js";
import * as settings from "./settings.js";
import { escapeHtml, fresh, isStaff, sha256 } from "./util.js";

const DUE = "ai-review:profile:due";
const PENDING_INDEX = "ai-review:profile:pending";
const FIELDS: readonly ProfileField[] = ["aboutme", "signature"];

interface ProfileKey {
  uid: Id;
  field: ProfileField;
}

const memberOf = ({ uid, field }: ProfileKey) => `${field}:${uid}`;
const stateKey = ({ uid, field }: ProfileKey) => `ai-review:profile:state:${field}:${uid}`;
const pendingKey = (uid: Id, field: ProfileField) => `${PENDING_INDEX}:${field}:${uid}`;
const lockName = ({ uid, field }: ProfileKey) => `profile:${field}:${uid}`;

export function isProfileField(value: unknown): value is ProfileField {
  return value === "aboutme" || value === "signature";
}

function parseMember(member: string): ProfileKey | null {
  const index = member.indexOf(":");
  if (index <= 0) return null;
  const field = member.slice(0, index);
  const uid = member.slice(index + 1);
  return isProfileField(field) && uid ? { uid, field } : null;
}

export function revisionFor(uid: Id, field: ProfileField, content: string): string {
  return sha256(JSON.stringify([field, String(uid), content]));
}

async function saveState(key: ProfileKey, value: ProfileState): Promise<void> {
  await db.set(stateKey(key), JSON.stringify(value));
  await db.sortedSetAdd(DUE, value.due, memberOf(key));
}

export async function getPending(
  uid: Id,
  field: ProfileField
): Promise<PendingProfileRecord | null> {
  const key = pendingKey(uid, field);
  fresh(key);
  const record = await db.getObject<Record<string, unknown>>(key);
  if (!record) return null;
  return {
    ...(record as unknown as PendingProfileRecord),
    itemType: field,
    field,
    ts: Number(record.ts),
    score: Number(record.score),
    reasons: audit.reasons(JSON.parse(String(record.reasons || "[]"))),
    previousContent: String(record.previousContent ?? ""),
    rolledBack: record.rolledBack === true || Number(record.rolledBack) === 1
  };
}

export async function putPending(record: PendingProfileRecord): Promise<void> {
  await db.setObject(pendingKey(record.uid, record.field), {
    uid: record.uid,
    field: record.field,
    username: record.username ?? "",
    userslug: record.userslug ?? "",
    content: record.content ?? "",
    previousContent: record.previousContent ?? "",
    revision: record.revision ?? "",
    reviewedRevision: record.reviewedRevision ?? "",
    verdict: record.verdict ?? "",
    score: record.score ?? 0,
    model: record.model ?? "",
    ts: record.ts ?? 0,
    rollbackFailure: record.rollbackFailure ?? "",
    reasons: JSON.stringify(audit.reasons(record.reasons)),
    rolledBack: record.rolledBack ? 1 : 0
  });
  await db.sortedSetAdd(
    PENDING_INDEX,
    Number(record.ts) || Date.now(),
    memberOf({ uid: record.uid, field: record.field })
  );
}

export async function removePending(uid: Id, field: ProfileField): Promise<void> {
  await db.sortedSetRemove(PENDING_INDEX, memberOf({ uid, field }));
  await db.delete(pendingKey(uid, field));
}

export async function listPending(filterField?: ProfileField): Promise<PendingProfileRecord[]> {
  const results: PendingProfileRecord[] = [];
  for (let offset = 0; ; offset += 100) {
    const members = await db.getSortedSetRevRange(PENDING_INDEX, offset, offset + 99);
    for (const member of members) {
      const parsed = parseMember(member);
      if (!parsed || (filterField && parsed.field !== filterField)) continue;
      const record = await getPending(parsed.uid, parsed.field);
      if (!record) continue;
      const snapshot = await current(parsed.uid, parsed.field);
      if (!snapshot) continue;
      results.push({
        ...record,
        username: snapshot.username || record.username,
        userslug: snapshot.userslug || record.userslug
      });
    }
    if (members.length < 100) break;
  }
  return results;
}

export async function current(uid: Id, field: ProfileField): Promise<ProfileSnapshot | null> {
  fresh(scope.remote(uid) ? `userRemote:${uid}` : `user:${uid}`);
  const data = await user.getUserFields(uid, ["uid", "username", "userslug", field]);
  if (!data?.username) return null;
  const content = String(data[field] ?? "");
  return {
    uid,
    editorUid: uid,
    field,
    username: String(data.username),
    userslug: String(data.userslug || ""),
    content,
    revision: revisionFor(uid, field, content)
  };
}

export async function clearLocked(
  uid: Id,
  field: ProfileField,
  clearPendingRecord = false
): Promise<void> {
  const key = { uid, field };
  await db.sortedSetRemove(DUE, memberOf(key));
  await db.delete(stateKey(key));
  if (clearPendingRecord) await removePending(uid, field);
}

export async function scheduleLocked(
  snapshot: ProfileSnapshot,
  config: Settings,
  previousContent: string,
  editorUid: Id = snapshot.editorUid
): Promise<ProfileState> {
  const next: ProfileState = {
    generation: randomUUID(),
    previousContent,
    due: Date.now() + config.debounceSeconds * 1000,
    retries: 0,
    editorUid
  };
  await saveState({ uid: snapshot.uid, field: snapshot.field }, next);
  return next;
}

async function notify(record: PendingProfileRecord, author = false): Promise<void> {
  try {
    const profilePath = record.userslug
      ? `/user/${encodeURIComponent(record.userslug)}`
      : `/uid/${encodeURIComponent(String(record.uid))}`;
    const notification = await notifications.create({
      nid: `ai-review:profile:${record.field}:${author ? "rollback" : "pending"}:${record.uid}:${record.revision}`,
      type: "ai-review",
      bodyShort: `[[ai-review:notification-${record.field}-${author ? "rollback" : "pending"}]]`,
      bodyLong: audit
        .reasons(record.reasons)
        .map((r) => escapeHtml(r))
        .join("; "),
      path: author ? profilePath : `/ai-review?type=${record.field}`,
      from: 0
    });
    if (author) {
      await notifications.push(notification, [record.uid]);
    } else {
      await notifications.pushGroups(notification, ["administrators", "Global Moderators"]);
    }
  } catch {
    winston.warn("[ai-review] Could not deliver a profile moderation notification");
  }
}

function profileAuditBase(record: {
  uid: Id;
  field: ProfileField;
  verdict?: PendingProfileRecord["verdict"];
  score?: number;
  reasons?: string[];
  model?: string;
  revision?: string;
}) {
  return {
    uid: record.uid,
    kind: record.field,
    verdict: record.verdict,
    score: record.score,
    reasons: record.reasons,
    model: record.model,
    revision: record.revision
  };
}

export async function restoreLocked(
  record: PendingProfileRecord,
  actorUid: Id,
  config: Settings,
  targetContent: string = record.previousContent
): Promise<RestoreResult<ProfileSnapshot, ProfileRestoreReason>> {
  const snapshot = await current(record.uid, record.field);
  if (!snapshot || snapshot.revision !== record.revision) {
    return { restored: false, reason: "stale-edit", snapshot };
  }
  try {
    await user.setUserField(record.uid, record.field, targetContent);
  } catch {
    return {
      restored: false,
      reason: "restore-failed",
      snapshot: await current(record.uid, record.field)
    };
  }
  const after = await current(record.uid, record.field);
  await audit.record({
    ...profileAuditBase(record),
    action: targetContent === "" && record.previousContent !== "" ? "clear" : "rollback",
    actorUid: actorUid || config.reviewerUid || 0
  });
  await notify(record, true);
  if (!after || after.content !== targetContent) {
    return { restored: false, reason: "stale-edit", snapshot: after };
  }
  return { restored: true, snapshot: after };
}

const engine = createReviewEngine<ProfileKey, ProfileState, ProfileSnapshot, PendingProfileRecord>({
  label: "Profile review",
  dueKey: DUE,
  validActions: ["approve", "rollback", "clear"],
  parseMember,
  memberOf,
  lockName,
  stateKey,
  saveState,
  clearLocked: (key, remove) => clearLocked(key.uid, key.field, remove),
  current: (key) => current(key.uid, key.field),
  isEmpty: (snapshot) => !snapshot.content.trim(),
  isExempt: async (_snapshot, st, config) =>
    (Number(config.reviewerUid) > 0 && String(st.editorUid) === String(config.reviewerUid)) ||
    (await scope.exempt(st.editorUid, undefined, config, "profile")),
  buildContext: (snapshot) => scope.profileContext(snapshot.uid, snapshot.field, snapshot.content),
  suspiciousAction: (config) => config.suspiciousProfileAction,
  rescheduleLocked: async (_key, snapshot, prev, config) => {
    await scheduleLocked(snapshot, config, prev.previousContent, prev.editorUid);
  },
  rescheduleFromPendingLocked: async (_key, snapshot, record, config) => {
    await scheduleLocked(
      snapshot,
      config,
      record.rolledBack ? "" : record.previousContent,
      snapshot.editorUid
    );
  },
  toPending: (snapshot, st, verdict, ts) => ({
    ...snapshot,
    ...verdict,
    editorUid: st.editorUid,
    previousContent: st.previousContent,
    itemType: snapshot.field,
    reasons: audit.reasons(verdict.reasons),
    ts
  }),
  getPending: (key) => getPending(key.uid, key.field),
  putPending,
  restoreLocked: (entry, actorUid, config) =>
    restoreLocked(entry, actorUid, config, entry.previousContent),
  applyRestored: (entry, snapshot) => {
    entry.revision = snapshot.revision;
  },
  canAct: (actorUid) => isStaff(actorUid),
  executeNonRollback: async (action, { uid, field }, record, actorUid) => {
    if (action === "clear") await user.setUserField(uid, field, "");
    await audit.record({ ...profileAuditBase(record), action, actorUid });
    if (action === "clear") await notify(record, true);
  },
  mapRestoreError: (reason) =>
    reason === "stale-edit" ? "[[ai-review:stale-edit]]" : "[[ai-review:action-error]]",
  auditBase: profileAuditBase,
  notifyPending: (entry) => notify(entry)
});

export const { tick, start, stop } = engine;
export const state = (uid: Id, field: ProfileField) => engine.state({ uid, field });

export async function act(
  uid: Id,
  field: ProfileField,
  action: string,
  actorUid: Id,
  revision: unknown
): Promise<{ uid: Id; field: ProfileField; action: string }> {
  await engine.act({ uid, field }, action, actorUid, revision);
  return { uid, field, action };
}

export async function enqueue({
  uid: callerUid,
  data,
  fields,
  oldData
}: ProfileUpdateHook): Promise<void> {
  const targetUid = data?.uid;
  if (!targetUid) return;
  const config = await settings.load();
  if (Number(config.reviewerUid) > 0 && String(callerUid) === String(config.reviewerUid)) return;
  if (await scope.exempt(callerUid, undefined, config, "profile")) return;

  for (const field of FIELDS) {
    if ((fields && !fields.includes(field)) || typeof data?.[field] !== "string") continue;
    const prevValue = String(oldData?.[field] ?? "").trim();
    if (String(data[field]).trim() === prevValue) continue;
    await locks.withLock(lockName({ uid: targetUid, field }), async (lease) => {
      const snapshot = await current(targetUid, field);
      if (!snapshot) return;
      if (!snapshot.content.trim()) {
        await lease.assertOwned();
        await clearLocked(targetUid, field, true);
        return;
      }
      const previous = await state(targetUid, field);
      const queued = await getPending(targetUid, field);
      const baseline = previous
        ? previous.previousContent
        : queued && !queued.rolledBack
          ? queued.previousContent
          : prevValue;
      await lease.assertOwned();
      await scheduleLocked({ ...snapshot, editorUid: callerUid }, config, baseline, callerUid);
    });
  }
}

export async function purgeUser({ uid }: { uid?: Id }): Promise<void> {
  if (!uid) return;
  for (const field of FIELDS) {
    await locks.withLock(lockName({ uid, field }), async () => clearLocked(uid, field, true));
  }
}
