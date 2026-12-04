import { randomUUID } from "node:crypto";
import type {
  EditHook,
  EditRestoreReason,
  EditState,
  Id,
  PendingRecord,
  RestoreResult,
  Settings,
  Snapshot
} from "./types.js";
import { categories, db, meta, notifications, posts, privileges, topics, winston } from "./host.js";
import * as audit from "./audit.js";
import * as locks from "./locks.js";
import * as pending from "./pending.js";
import { createReviewEngine } from "./reviewEngine.js";
import * as scope from "./scope.js";
import * as settings from "./settings.js";
import { canModerate, escapeHtml, fresh, isStaff, sha256 } from "./util.js";

const DUE = "ai-review:edit:due";
const stateKey = (pid: Id) => `ai-review:edit:state:${pid}`;
const sinceKey = (pid: Id) => `ai-review:edit:since:${pid}`;

async function saveState(pid: Id, value: EditState): Promise<void> {
  await db.set(stateKey(pid), JSON.stringify(value));
  await db.set(sinceKey(pid), String(value.since));
  await db.sortedSetAdd(DUE, value.due, pid);
}

export async function current(pid: Id): Promise<Snapshot | null> {
  fresh(`post:${pid}`);
  const post = await posts.getPostData(pid);
  if (!post?.pid || Number(post.deleted)) return null;
  fresh(`topic:${post.tid}`);
  const topic = await topics.getTopicFields(post.tid, [
    "cid",
    "mainPid",
    "title",
    "tags",
    "deleted"
  ]);
  if (!topic?.cid || Number(topic.deleted)) return null;
  const main = String(topic.mainPid) === String(pid);
  const title = main ? String(topic.title || "") : "";
  const tags = main
    ? (topic.tags || []).map((tag) => String(typeof tag === "object" ? (tag.value ?? tag) : tag))
    : [];
  const content = String(post.sourceContent || post.content || "");
  const edited = Number(post.edited) || 0;
  const revision = sha256(
    JSON.stringify([String(pid), edited, content, title, tags, String(topic.cid)])
  );
  return {
    pid: post.pid,
    tid: post.tid,
    uid: post.uid,
    editorUid: post.editor || post.uid,
    cid: topic.cid,
    edited,
    title,
    tags,
    content,
    revision
  };
}

export async function clearLocked(pid: Id, removePending = false): Promise<void> {
  // Every caller holds edit:<pid>; never remove a newer enqueue outside this lock.
  await db.sortedSetRemove(DUE, pid);
  await db.delete(stateKey(pid));
  await db.delete(sinceKey(pid));
  if (removePending) await pending.remove(pid);
}

export async function scheduleLocked(
  snapshot: Snapshot,
  config: Settings,
  previous: { since: number } | null = null
): Promise<EditState> {
  const editedAt = snapshot.edited || Date.now();
  const next: EditState = {
    generation: randomUUID(),
    since: previous ? Math.min(Number(previous.since), editedAt) : editedAt,
    due: Date.now() + config.debounceSeconds * 1000,
    retries: 0,
    editorUid: snapshot.editorUid
  };
  await saveState(snapshot.pid, next);
  return next;
}

async function notify(record: PendingRecord, author = false): Promise<void> {
  try {
    const notification = await notifications.create({
      nid: `ai-review:${author ? "rollback" : "pending"}:${record.pid}:${record.revision}`,
      type: "ai-review",
      pid: record.pid,
      tid: record.tid,
      bodyShort: author
        ? "[[ai-review:notification-rollback]]"
        : "[[ai-review:notification-pending]]",
      bodyLong: audit
        .reasons(record.reasons)
        .map((r) => escapeHtml(r))
        .join("; "),
      path: author ? `/post/${record.pid}` : "/ai-review?type=edit",
      from: 0
    });
    if (author) {
      await notifications.push(notification, [record.uid]);
    } else {
      const moderators = await categories.getModerators(record.cid);
      await notifications.push(
        notification,
        moderators.map((m) => m.uid)
      );
      await notifications.pushGroups(notification, ["administrators", "Global Moderators"]);
    }
  } catch {
    winston.warn("[ai-review] Could not deliver a moderation notification");
  }
}

export async function restoreLocked(
  record: PendingRecord,
  actorUid: Id,
  config: Settings
): Promise<RestoreResult<Snapshot, EditRestoreReason>> {
  const snapshot = await current(record.pid);
  if (!snapshot || snapshot.revision !== record.revision) {
    return { restored: false, reason: "stale-edit", snapshot };
  }
  if (Number(meta.config.enablePostHistory) !== 1) {
    return { restored: false, reason: "history-unavailable", snapshot };
  }
  const bot = config.reviewerUid;
  if (!(await isStaff(bot)) || !(await privileges.posts.canEdit(record.pid, bot)).flag) {
    return { restored: false, reason: "reviewer-unavailable", snapshot };
  }
  const timestamps = await posts.diffs.list(record.pid);
  const diffs = await posts.diffs.get(record.pid, Number(record.since) - 1);
  if (
    !timestamps.some((t) => Number(t) === Number(record.since)) ||
    !diffs.length ||
    diffs.some((d) => !d)
  ) {
    return { restored: false, reason: "history-unavailable", snapshot };
  }
  // Checking again after history/privilege I/O also catches title/tag-only edits.
  const rechecked = await current(record.pid);
  if (rechecked?.revision !== record.revision) {
    return { restored: false, reason: "stale-edit", snapshot: rechecked };
  }
  let restored;
  try {
    restored = await posts.diffs.restore(record.pid, Number(record.since) - 1, bot);
    const tagDiffs = diffs.filter((d) => Object.hasOwn(d, "tags"));
    const oldestTags = tagDiffs.at(-1)?.tags;
    // NodeBB 4.16 ignores an empty historical tag string in diffs.restore.
    if (oldestTags === "" && restored.topic?.tags?.length) {
      const mid = await current(record.pid);
      if (!mid || mid.edited !== Number(restored.post.edited)) {
        return { restored: false, reason: "stale-edit", snapshot: mid };
      }
      restored = await posts.edit({
        pid: record.pid,
        uid: bot,
        content: mid.content,
        title: mid.title,
        tags: []
      });
    }
  } catch {
    return { restored: false, reason: "restore-failed", snapshot: await current(record.pid) };
  }
  const after = await current(record.pid);
  await audit.record({ ...record, kind: "edit", action: "rollback", actorUid: actorUid || bot });
  await notify(record, true);
  if (!after || after.edited !== Number(restored.post.edited)) {
    return { restored: false, reason: "stale-edit", snapshot: after };
  }
  return { restored: true, snapshot: after };
}

const engine = createReviewEngine<Id, EditState, Snapshot, PendingRecord>({
  label: "Edit review",
  dueKey: DUE,
  validActions: ["approve", "rollback", "delete"],
  parseMember: (member) => member || null,
  memberOf: (pid) => String(pid),
  lockName: (pid) => `edit:${pid}`,
  stateKey,
  saveState,
  clearLocked,
  current,
  isExempt: async (snapshot, _st, config) =>
    (Number(config.reviewerUid) > 0 && String(snapshot.editorUid) === String(config.reviewerUid)) ||
    (await scope.exempt(snapshot.editorUid, snapshot.cid, config, "edit")),
  buildContext: (snapshot) => scope.context(snapshot.uid, snapshot),
  suspiciousAction: (config) => config.suspiciousEditAction,
  rescheduleLocked: async (_pid, snapshot, prev, config) => {
    await scheduleLocked(snapshot, config, prev);
  },
  rescheduleFromPendingLocked: async (_pid, snapshot, record, config) => {
    await scheduleLocked(snapshot, config, record.rolledBack ? null : record);
  },
  toPending: (snapshot, st, verdict, ts) => ({
    ...snapshot,
    ...verdict,
    since: st.since,
    reasons: audit.reasons(verdict.reasons),
    ts
  }),
  getPending: pending.get,
  putPending: pending.put,
  restoreLocked,
  applyRestored: (entry, snapshot) => {
    entry.revision = snapshot.revision;
    entry.edited = snapshot.edited;
  },
  canAct: (actorUid, snapshot) => canModerate(actorUid, snapshot.cid),
  executeNonRollback: async (action, pid, record, actorUid) => {
    if (action === "delete") await posts.tools.delete(actorUid, pid);
    await audit.record({ ...record, kind: "edit", action, actorUid });
  },
  mapRestoreError: (reason) =>
    `[[ai-review:${reason === "restore-failed" ? "reviewer-unavailable" : reason}]]`,
  auditBase: (record) => ({ ...record, kind: "edit" }),
  notifyPending: (entry) => notify(entry)
});

export const { state, tick, start, stop } = engine;

export async function act(
  pid: Id,
  action: string,
  actorUid: Id,
  revision: unknown
): Promise<{ pid: Id; action: string }> {
  await engine.act(pid, action, actorUid, revision);
  return { pid, action };
}

export async function enqueue({ post, uid }: EditHook): Promise<void> {
  if (!post?.pid || (post.changed === false && !post.topic?.renamed && !post.topic?.tagsupdated)) {
    return;
  }
  const pid = post.pid;
  const config = await settings.load();
  if (Number(config.reviewerUid) > 0 && String(uid) === String(config.reviewerUid)) return;
  const cid = post.cid || post.topic?.cid || (await topics.getTopicField(post.tid, "cid"));
  if (await scope.exempt(uid, cid, config, "edit")) return;

  await locks.withLock(`edit:${pid}`, async (lease) => {
    const snapshot = await current(pid);
    if (!snapshot) return;
    const previous = await state(pid);
    const queued = await pending.get(pid);
    const baseline = previous || (queued && !queued.rolledBack ? queued : null);
    await lease.assertOwned();
    await scheduleLocked(
      { ...snapshot, edited: Number(post.edited) || snapshot.edited, editorUid: uid },
      config,
      baseline
    );
  });
}

export async function restore(
  record: PendingRecord,
  actorUid: Id
): Promise<RestoreResult<Snapshot, EditRestoreReason>> {
  const config = await settings.load();
  return await locks.withLock(`edit:${record.pid}`, async () => {
    const result = await restoreLocked(record, actorUid, config);
    if (result.reason === "stale-edit" && result.snapshot) {
      await scheduleLocked(result.snapshot, config, await state(record.pid));
    }
    return result;
  });
}

export async function purge({ posts: removed }: { posts?: (Id | { pid: Id })[] }): Promise<void> {
  for (const post of removed || []) {
    const pid = typeof post === "object" ? post.pid : post;
    await locks.withLock(`edit:${pid}`, async () => clearLocked(pid, true));
  }
}
