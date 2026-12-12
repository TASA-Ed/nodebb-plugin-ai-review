import { createHash } from "node:crypto";
import type { Id, ReviewFilterType, Settings } from "./types.js";
import { db, groups, nconf, privileges, user, winston } from "./host.js";
import * as settingsStore from "./settings.js";

const HTML_ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
  "[": "&#91;",
  "]": "&#93;"
};

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function escapeHtml(value: unknown, escapeBrackets = false): string {
  return String(value).replace(
    escapeBrackets ? /[&<>"'[\]]/g : /[&<>"']/g,
    (ch) => HTML_ENTITIES[ch]
  );
}

export function parseHttpUrl(value: string, { allowQueryHash = true } = {}): URL | null {
  try {
    const url = new URL(value);
    if (
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      url.username ||
      url.password ||
      (!allowQueryHash && (url.search || url.hash))
    ) {
      return null;
    }
    return url;
  } catch {
    return null;
  }
}

export function fresh(key: string): void {
  // Mongo/Postgres object caches are process-local; a lease does not invalidate them.
  db.objectCache?.del(key);
}

export function clampPage(value: unknown, max = 1_000_000): number {
  return Math.max(1, Math.min(max, Math.floor(Number(value)) || 1));
}

export function normalizeFilterType(value: unknown): ReviewFilterType {
  return value === "edit" || value === "aboutme" || value === "signature" ? value : "all";
}

export async function isStaff(uid: Id | undefined): Promise<boolean> {
  if (!(Number(uid) > 0)) return false;
  return (await user.isAdministrator(uid)) || (await user.isGlobalModerator(uid));
}

export async function isModerator(uid: Id | undefined): Promise<boolean> {
  if (!(Number(uid) > 0)) return false;
  const [admin, globalMod, cids] = await Promise.all([
    user.isAdministrator(uid),
    user.isGlobalModerator(uid),
    user.getModeratedCids(uid!)
  ]);
  return admin || globalMod || cids.length > 0;
}

export async function canModerate(uid: Id | undefined, cid: Id | undefined): Promise<boolean> {
  if (!(Number(uid) > 0)) return false;
  return (await isStaff(uid)) || (await privileges.categories.isAdminOrMod(cid, uid));
}

/** Return the NodeBB administrator and global moderator group names across 4.16.x and 4.17+. */
export function staffGroups(): string[] {
  return ["administrators", groups?.GLOBAL_MODERATORS || "Global Moderators"];
}

export interface Poller {
  tick(): Promise<void>;
  start(): void;
  stop(): Promise<void> | undefined;
}

export function createPoller(
  dueKey: string,
  processOne: (member: string, config: Settings) => Promise<void>,
  label: string
): Poller {
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;

  async function tick(): Promise<void> {
    if (!nconf.get("isPrimary")) return;
    if (running) return await running;
    running = (async () => {
      const config = await settingsStore.load();
      const members = await db.getSortedSetRangeByScore(dueKey, 0, 100, "-inf", Date.now());
      const concurrency = Math.max(1, config.maxConcurrency);
      for (let offset = 0; offset < members.length; offset += concurrency) {
        await Promise.all(
          members.slice(offset, offset + concurrency).map((member) =>
            processOne(member, config).catch(() => {
              winston.warn(`[ai-review] ${label} deferred after a storage failure`);
            })
          )
        );
      }
    })();
    try {
      await running;
    } finally {
      running = undefined;
    }
  }

  function start(): void {
    if (!nconf.get("isPrimary") || timer) return;
    const poll = () => tick().catch(() => winston.warn(`[ai-review] ${label} polling failed`));
    timer = setInterval(poll, 3000);
    timer.unref();
    poll();
  }

  function stop(): Promise<void> | undefined {
    clearInterval(timer);
    timer = undefined;
    return running;
  }

  return { tick, start, stop };
}
