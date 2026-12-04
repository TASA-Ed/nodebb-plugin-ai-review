import { randomUUID } from "node:crypto";
import type { AuditEntry, AuditFields, Page, PageOptions } from "./types.js";
import { db, socketIO } from "./host.js";

export const AUDIT_FOLLOW_ROOM = "admin_ai_review_audit";

const PAGE_SIZE = 30;
const FIELDS = [
  "pid",
  "queueId",
  "uid",
  "cid",
  "kind",
  "verdict",
  "model",
  "action",
  "actorUid",
  "revision"
] as const;

function cleanText(value: unknown, limit = 1000): string {
  // Strip non-printing control characters from provider/user text before storage.
  return String(value ?? "") // oxlint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .slice(0, limit);
}

export function reasons(value: unknown): string[] {
  return (Array.isArray(value) ? value : [])
    .filter((item): item is string => typeof item === "string")
    .slice(0, 10)
    .map((item) => cleanText(item));
}

export async function record(fields: AuditFields): Promise<string> {
  const ts = Date.now();
  const score = Number.isFinite(Number(fields.score)) ? Number(fields.score) : 0;
  const cleanReasons = reasons(fields.reasons);
  const entry: AuditEntry = { id: randomUUID(), ts, score, reasons: cleanReasons };
  for (const field of FIELDS) {
    if (fields[field] !== undefined && fields[field] !== null) {
      entry[field] = cleanText(fields[field], 500);
    }
  }
  await db.setObject(`ai-review:log:${entry.id}`, {
    ...entry,
    reasons: JSON.stringify(cleanReasons)
  });
  await db.sortedSetAdd("ai-review:log", ts, entry.id);
  socketIO?.in(AUDIT_FOLLOW_ROOM)?.emit("event:ai-review.audit", entry);
  return entry.id;
}

export async function list({ page: rawPage = 1 }: PageOptions = {}): Promise<Page<AuditEntry>> {
  const count = await db.sortedSetCard("ai-review:log");
  const pageCount = Math.max(1, Math.ceil(count / PAGE_SIZE));
  const page = Math.min(Math.max(1, Math.floor(Number(rawPage) || 1)), pageCount);
  const ids = await db.getSortedSetRevRange(
    "ai-review:log",
    (page - 1) * PAGE_SIZE,
    page * PAGE_SIZE - 1
  );
  const rows = ids.length
    ? await db.getObjects<Record<string, unknown>>(ids.map((id) => `ai-review:log:${id}`))
    : [];
  const items: AuditEntry[] = rows
    .filter((row): row is Record<string, unknown> => row !== null)
    .map((row) => ({
      ...(row as unknown as AuditEntry),
      ts: Number(row.ts),
      score: Number(row.score),
      reasons: reasons(JSON.parse(String(row.reasons || "[]")))
    }));
  return { items, page, pageCount };
}
