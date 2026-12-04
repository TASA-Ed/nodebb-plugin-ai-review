import type { Id, Page, PageOptions, PendingRecord, UnifiedPendingRecord } from "./types.js";
import { db } from "./host.js";
import * as audit from "./audit.js";
import * as review from "./editReview.js";
import * as profileReview from "./profileReview.js";
import { canModerate, clampPage, fresh, isStaff, normalizeFilterType } from "./util.js";

export { normalizeFilterType };

const INDEX = "ai-review:edit:pending";
const PAGE_SIZE = 20;
const key = (pid: Id) => `${INDEX}:${pid}`;

export async function get(pid: Id): Promise<PendingRecord | null> {
  fresh(key(pid));
  const record = await db.getObject<Record<string, unknown>>(key(pid));
  if (!record) return null;
  return {
    ...(record as unknown as PendingRecord),
    itemType: "edit",
    since: Number(record.since),
    edited: Number(record.edited),
    ts: Number(record.ts),
    score: Number(record.score),
    reasons: audit.reasons(JSON.parse(String(record.reasons || "[]"))),
    tags: JSON.parse(String(record.tags || "[]")),
    rolledBack: record.rolledBack === true || Number(record.rolledBack) === 1
  };
}

// Mutation callers hold locks.withLock(`edit:${pid}`, ...).
export async function put(record: PendingRecord): Promise<void> {
  await db.setObject(key(record.pid), {
    pid: record.pid,
    tid: record.tid,
    uid: record.uid,
    cid: record.cid,
    since: record.since,
    edited: record.edited,
    revision: record.revision ?? "",
    reviewedRevision: record.reviewedRevision ?? "",
    verdict: record.verdict ?? "",
    score: record.score ?? 0,
    model: record.model ?? "",
    ts: record.ts ?? 0,
    title: record.title ?? "",
    content: record.content ?? "",
    rollbackFailure: record.rollbackFailure ?? "",
    reasons: JSON.stringify(audit.reasons(record.reasons)),
    tags: JSON.stringify(record.tags || []),
    rolledBack: record.rolledBack ? 1 : 0
  });
  await db.sortedSetAdd(INDEX, Number(record.ts) || Date.now(), record.pid);
}

export async function remove(pid: Id): Promise<void> {
  await db.sortedSetRemove(INDEX, pid);
  await db.delete(key(pid));
}

async function listEdits(uid: Id): Promise<(PendingRecord & { itemType: "edit" })[]> {
  const allowed: (PendingRecord & { itemType: "edit" })[] = [];
  const permission = new Map<string, boolean>();
  for (let offset = 0; ; offset += 100) {
    const pids = await db.getSortedSetRevRange(INDEX, offset, offset + 99);
    for (const pid of pids) {
      const record = await get(pid);
      if (!record) continue;
      const snapshot = await review.current(pid);
      if (!snapshot) continue;
      const cid = String(snapshot.cid);
      if (!permission.has(cid)) permission.set(cid, await canModerate(uid, cid));
      if (permission.get(cid)) allowed.push({ ...record, itemType: "edit", cid: snapshot.cid });
    }
    if (pids.length < 100) break;
  }
  return allowed;
}

export async function list(
  uid: Id,
  { page: rawPage = 1, type: rawType }: PageOptions = {}
): Promise<Page<UnifiedPendingRecord>> {
  if (!(Number(uid) > 0)) throw new Error("[[error:no-privileges]]");
  const filterType = normalizeFilterType(rawType);
  const canModerateProfiles = await isStaff(uid);
  const combined: UnifiedPendingRecord[] = [];
  if (filterType === "all" || filterType === "edit") {
    combined.push(...(await listEdits(uid)));
  }
  if (
    canModerateProfiles &&
    (filterType === "all" || filterType === "aboutme" || filterType === "signature")
  ) {
    combined.push(
      ...(await profileReview.listPending(filterType === "all" ? undefined : filterType))
    );
  }
  combined.sort((a, b) => Number(b.ts) - Number(a.ts));
  const pageCount = Math.max(1, Math.ceil(combined.length / PAGE_SIZE));
  const page = Math.min(clampPage(rawPage), pageCount);
  return { items: combined.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), page, pageCount };
}

export async function act(pid: Id, action: string, actorUid: Id, revision: unknown) {
  return await review.act(pid, action, actorUid, revision);
}

export async function actUnified(
  itemType: "edit" | "aboutme" | "signature",
  targetId: Id,
  action: string,
  actorUid: Id,
  revision: unknown
) {
  return itemType === "edit"
    ? await review.act(targetId, action, actorUid, revision)
    : await profileReview.act(targetId, itemType, action, actorUid, revision);
}
