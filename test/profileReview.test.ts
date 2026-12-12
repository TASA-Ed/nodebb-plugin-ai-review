import assert from "node:assert/strict";
import { test } from "node:test";
import type * as PendingModule from "../lib/pending.js";
import type * as ProfileReviewModule from "../lib/profileReview.js";
import { createModuleGraph } from "./helpers.js";

type Id = string | number;

interface UserRecord {
  uid: Id;
  username: string;
  userslug: string;
  aboutme: string;
  signature: string;
  joindate: number;
  postcount: number;
  reputation: number;
}

interface Verdict {
  verdict: string;
  score: number;
  reasons: string[];
  categories?: string[];
  model?: string;
}

interface HarnessOptions {
  debounceSeconds?: number;
  suspiciousProfileAction?: "keep" | "rollback";
  profileEnabled?: boolean;
  globalModeratorsGroup?: string;
}

function harness(options: HarnessOptions = {}) {
  const kv = new Map<string, string>();
  const objects = new Map<string, Record<string, unknown>>();
  const zsets = new Map<string, Map<string, number>>();
  const users = new Map<string, UserRecord>();
  const posts = new Map<string, Record<string, unknown>>();
  const topics = new Map<string, Record<string, unknown>>();
  const notices: { notice: Record<string, unknown>; uids?: Id[]; groups?: string[] }[] = [];
  const audits: Record<string, unknown>[] = [];
  const calls: Record<string, unknown>[] = [];
  let verdictFn: (context: Record<string, unknown>) => Promise<Verdict> = async () => ({
    verdict: "NORMAL",
    score: 0.1,
    reasons: ["ok"],
    categories: [],
    model: "m1"
  });
  let isPrimary = true;

  const config = {
    endpoint: "https://provider.test/v1",
    model: "m1",
    apiKey: "k",
    suspiciousThreshold: 0.5,
    abnormalThreshold: 0.85,
    scoreCorrection: false,
    timeoutMs: 8000,
    maxConcurrency: 4,
    cacheHours: 0,
    debounceSeconds: options.debounceSeconds ?? 0,
    reviewerUid: 2,
    editEnabled: true,
    profileEnabled: options.profileEnabled ?? true,
    suspiciousEditAction: "keep" as const,
    suspiciousProfileAction: options.suspiciousProfileAction ?? ("keep" as const),
    exemptGroups: ["trusted"],
    newPostCids: [],
    editCids: [],
    reviewRemote: false,
    promptVersion: "1"
  };

  users.set("10", {
    uid: 10,
    username: "alice",
    userslug: "alice",
    aboutme: "old bio",
    signature: "old sig",
    joindate: Date.now() - 86400000 * 10,
    postcount: 5,
    reputation: 3
  });
  users.set("11", {
    uid: 11,
    username: "bob",
    userslug: "bob",
    aboutme: "",
    signature: "",
    joindate: Date.now() - 86400000 * 2,
    postcount: 1,
    reputation: 0
  });

  const db = {
    objectCache: { del() {} },
    async get(key: string) {
      return kv.get(key) ?? null;
    },
    async set(key: string, value: string) {
      kv.set(key, String(value));
    },
    async delete(key: string) {
      kv.delete(key);
      objects.delete(key);
    },
    async getObject(key: string) {
      const value = objects.get(key);
      return value ? { ...value } : null;
    },
    async getObjects(keys: string[]) {
      return keys.map((k) => {
        const v = objects.get(k);
        return v ? { ...v } : null;
      });
    },
    async setObject(key: string, value: Record<string, unknown>) {
      objects.set(key, { ...objects.get(key), ...value });
    },
    async sortedSetAdd(key: string, score: number, member: Id) {
      if (!zsets.has(key)) zsets.set(key, new Map());
      zsets.get(key)!.set(String(member), Number(score));
    },
    async sortedSetRemove(key: string, member: Id) {
      zsets.get(key)?.delete(String(member));
    },
    async sortedSetScore(key: string, member: Id) {
      return zsets.get(key)?.get(String(member)) ?? null;
    },
    async getSortedSetRevRange(key: string, start: number, stop: number) {
      const map = zsets.get(key);
      if (!map) return [];
      const sorted = [...map.entries()].sort((a, b) => b[1] - a[1]).map(([m]) => m);
      return sorted.slice(start, stop === -1 ? undefined : stop + 1);
    },
    async getSortedSetRangeByScore(
      key: string,
      start: number,
      count: number,
      min: string | number,
      max: number
    ) {
      const map = zsets.get(key);
      if (!map) return [];
      const minVal = min === "-inf" ? -Infinity : Number(min);
      const sorted = [...map.entries()]
        .filter(([, score]) => score >= minVal && score <= max)
        .sort((a, b) => a[1] - b[1])
        .map(([m]) => m);
      return sorted.slice(start, start + count);
    }
  };

  const host = {
    db,
    nconf: { get: (key: string) => (key === "isPrimary" ? isPrimary : "") },
    winston: { warn() {} },
    user: {
      isAdministrator: async (uid: Id) => Number(uid) === 1,
      isGlobalModerator: async (uid: Id) => Number(uid) === 2,
      getModeratedCids: async (uid: Id) => (Number(uid) === 3 ? [4] : []),
      getUserFields: async (uid: Id, fields: string[]) => {
        const u = users.get(String(uid));
        if (!u) return null;
        const out: Record<string, unknown> = {};
        for (const f of fields) out[f] = u[f as keyof UserRecord];
        return out;
      },
      setUserField: async (uid: Id, field: string, value: unknown) => {
        const u = users.get(String(uid));
        if (!u) throw new Error("no user");
        (u as unknown as Record<string, unknown>)[field] = String(value);
      }
    },
    groups: {
      ...(options.globalModeratorsGroup
        ? { GLOBAL_MODERATORS: options.globalModeratorsGroup }
        : {}),
      isMemberOfAny: async (uid: Id, list: string[]) =>
        Number(uid) === 99 && list.includes("trusted")
    },
    categories: {
      getCategoryField: async () => "General",
      getModerators: async () => []
    },
    topics: {
      getTopicFields: async (tid: Id) => topics.get(String(tid)) ?? null,
      getTopicField: async (tid: Id, field: string) => topics.get(String(tid))?.[field]
    },
    posts: {
      getPostData: async (pid: Id) => posts.get(String(pid)) ?? null,
      getPostFields: async (pid: Id) => posts.get(String(pid)) ?? {},
      tools: { delete: async () => {} }
    },
    privileges: {
      categories: {
        isAdminOrMod: async (cid: Id, uid: Id) =>
          Number(uid) === 1 || Number(uid) === 2 || (Number(uid) === 3 && Number(cid) === 4)
      }
    },
    notifications: {
      create: async (notice: Record<string, unknown>) => notice,
      push: async (notice: Record<string, unknown>, uids: Id[]) => {
        notices.push({ notice, uids });
      },
      pushGroups: async (notice: Record<string, unknown>, groups: string[]) => {
        notices.push({ notice, groups });
      }
    }
  };

  const locks = {
    async withLock<T>(_key: string, fn: (lease: { assertOwned(): Promise<void> }) => Promise<T>) {
      return await fn({ assertOwned: async () => {} });
    }
  };

  const auditMod = {
    reasons: (value: unknown) => (Array.isArray(value) ? value.map(String) : []),
    record: async (entry: Record<string, unknown>) => {
      audits.push(entry);
      return "audit-id";
    }
  };

  const load = createModuleGraph({
    "./host": host,
    "./settings": { load: async () => config },
    "./classifier": {
      classify: async (context: Record<string, unknown>) => {
        calls.push(context);
        return await verdictFn(context);
      }
    },
    "./locks": locks,
    "./audit": auditMod,
    "./editReview": {
      current: async (pid: Id) => {
        const p = posts.get(String(pid));
        if (!p) return null;
        return {
          pid: p.pid,
          tid: p.tid,
          uid: p.uid,
          editorUid: p.uid,
          cid: p.cid,
          edited: 1000,
          title: "Post title",
          tags: [],
          content: String(p.content || ""),
          revision: "post-rev-1"
        };
      },
      state: async () => null,
      clearLocked: async () => {},
      scheduleLocked: async () => {},
      restoreLocked: async () => ({ restored: true })
    }
  });
  const profileReview = load<typeof ProfileReviewModule>("profileReview");
  const pending = load<typeof PendingModule>("pending");
  return {
    config,
    users,
    posts,
    topics,
    notices,
    audits,
    calls,
    profileReview,
    pending,
    setVerdict(fn: (context: Record<string, unknown>) => Promise<Verdict>) {
      verdictFn = fn;
    },
    setPrimary(value: boolean) {
      isPrimary = value;
    }
  };
}

test("abnormal aboutme update auto-rolls back to previous value and notifies author", async () => {
  const h = harness();
  h.setVerdict(async () => ({
    verdict: "ABNORMAL",
    score: 0.95,
    reasons: ["Spam bio"],
    categories: ["spam"],
    model: "m1"
  }));
  const alice = h.users.get("10")!;
  alice.aboutme = "buy cheap spam links";
  await h.profileReview.enqueue({
    uid: 10,
    data: { uid: 10, aboutme: "buy cheap spam links" },
    fields: ["aboutme", "signature"],
    oldData: { aboutme: "old bio", signature: "old sig" }
  });
  await h.profileReview.tick();
  assert.equal(alice.aboutme, "old bio");
  assert.equal(await h.profileReview.getPending(10, "aboutme"), null);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].kind, "aboutme");
  assert.ok(h.notices.some((n) => n.uids?.map(String).includes("10")));
  assert.ok(h.audits.some((a) => a.kind === "aboutme" && a.action === "rollback"));
});

test("suspicious signature keeps visible by default, enters unified queue, and supports clear/rollback/approve", async () => {
  const h = harness({ suspiciousProfileAction: "keep" });
  h.setVerdict(async () => ({
    verdict: "SUSPICIOUS",
    score: 0.65,
    reasons: ["Suspicious link"],
    categories: ["spam"],
    model: "m1"
  }));
  const alice = h.users.get("10")!;
  alice.signature = "visit sketchy.example";
  await h.profileReview.enqueue({
    uid: 10,
    data: { uid: 10, signature: "visit sketchy.example" },
    fields: ["aboutme", "signature"],
    oldData: { aboutme: "old bio", signature: "old sig" }
  });
  await h.profileReview.tick();
  assert.equal(alice.signature, "visit sketchy.example");
  const pendingSig = await h.profileReview.getPending(10, "signature");
  assert.ok(pendingSig);
  assert.equal(pendingSig.previousContent, "old sig");
  assert.equal(pendingSig.rolledBack, false);
  assert.ok(h.notices.some((n) => n.groups?.includes("Global Moderators")));

  await assert.rejects(
    h.pending.actUnified("signature", 10, "rollback", 3, pendingSig.revision),
    /no-privileges/
  );

  await assert.rejects(
    h.pending.actUnified("signature", 10, "rollback", 2, "wrong-rev"),
    /stale-edit/
  );

  await h.pending.actUnified("signature", 10, "rollback", 2, pendingSig.revision);
  assert.equal(alice.signature, "old sig");
  assert.equal(await h.profileReview.getPending(10, "signature"), null);
});

test("suspicious profile with rollback action reverts immediately and keeps pending; clear wipes field", async () => {
  const h = harness({ suspiciousProfileAction: "rollback" });
  h.setVerdict(async () => ({
    verdict: "SUSPICIOUS",
    score: 0.7,
    reasons: ["Borderline promo"],
    categories: [],
    model: "m1"
  }));
  const alice = h.users.get("10")!;
  alice.aboutme = "promo bio";
  await h.profileReview.enqueue({
    uid: 10,
    data: { uid: 10, aboutme: "promo bio" },
    fields: ["aboutme"],
    oldData: { aboutme: "old bio" }
  });
  await h.profileReview.tick();
  assert.equal(alice.aboutme, "old bio");
  const pendingRecord = await h.profileReview.getPending(10, "aboutme");
  assert.ok(pendingRecord);
  assert.equal(pendingRecord.rolledBack, true);

  await h.pending.actUnified("aboutme", 10, "clear", 1, pendingRecord.revision);
  assert.equal(alice.aboutme, "");
  assert.equal(await h.profileReview.getPending(10, "aboutme"), null);
  assert.ok(h.audits.some((a) => a.kind === "aboutme" && a.action === "clear" && a.actorUid === 1));
});

test("unified pending.list merges edits, aboutme, and signature and supports type filtering and role scoping", async () => {
  const h = harness();
  h.posts.set("55", { pid: 55, tid: 1, uid: 10, cid: 4, content: "edited post" });
  await h.pending.put({
    pid: 55,
    tid: 1,
    uid: 10,
    cid: 4,
    since: 900,
    edited: 1000,
    title: "Post title",
    tags: [],
    content: "edited post",
    revision: "post-rev-1",
    verdict: "SUSPICIOUS",
    score: 0.6,
    reasons: ["Post reason"],
    model: "m1",
    ts: 2000
  });
  h.setVerdict(async () => ({
    verdict: "SUSPICIOUS",
    score: 0.7,
    reasons: ["Profile reason"],
    categories: [],
    model: "m1"
  }));
  h.users.get("10")!.aboutme = "suspicious bio";
  h.users.get("11")!.signature = "suspicious sig";
  await h.profileReview.enqueue({
    uid: 10,
    data: { uid: 10, aboutme: "suspicious bio" },
    fields: ["aboutme"],
    oldData: { aboutme: "" }
  });
  await h.profileReview.enqueue({
    uid: 11,
    data: { uid: 11, signature: "suspicious sig" },
    fields: ["signature"],
    oldData: { signature: "" }
  });
  await h.profileReview.tick();

  const all = await h.pending.list(2, { type: "all" });
  assert.equal(all.items.length, 3);
  assert.deepEqual(all.items.map((i) => i.itemType).sort(), ["aboutme", "edit", "signature"]);

  const onlyEdits = await h.pending.list(2, { type: "edit" });
  assert.equal(onlyEdits.items.length, 1);
  assert.equal(onlyEdits.items[0].itemType, "edit");

  const onlyAbout = await h.pending.list(2, { type: "aboutme" });
  assert.equal(onlyAbout.items.length, 1);
  assert.equal(onlyAbout.items[0].itemType, "aboutme");

  const onlySig = await h.pending.list(2, { type: "signature" });
  assert.equal(onlySig.items.length, 1);
  assert.equal(onlySig.items[0].itemType, "signature");

  const catModAll = await h.pending.list(3, { type: "all" });
  assert.equal(catModAll.items.length, 1);
  assert.equal(catModAll.items[0].itemType, "edit");
  const catModProfile = await h.pending.list(3, { type: "aboutme" });
  assert.equal(catModProfile.items.length, 0);
});

test("clearing own profile field cancels pending review and user deletion purges profile queue", async () => {
  const h = harness();
  h.setVerdict(async () => ({
    verdict: "SUSPICIOUS",
    score: 0.7,
    reasons: ["Flagged"],
    categories: [],
    model: "m1"
  }));
  const alice = h.users.get("10")!;
  alice.aboutme = "flagged bio";
  await h.profileReview.enqueue({
    uid: 10,
    data: { uid: 10, aboutme: "flagged bio" },
    fields: ["aboutme"],
    oldData: { aboutme: "old bio" }
  });
  await h.profileReview.tick();
  assert.ok(await h.profileReview.getPending(10, "aboutme"));

  alice.aboutme = "";
  await h.profileReview.enqueue({
    uid: 10,
    data: { uid: 10, aboutme: "" },
    fields: ["aboutme"],
    oldData: { aboutme: "flagged bio" }
  });
  assert.equal(await h.profileReview.getPending(10, "aboutme"), null);

  alice.signature = "flagged sig";
  await h.profileReview.enqueue({
    uid: 10,
    data: { uid: 10, signature: "flagged sig" },
    fields: ["signature"],
    oldData: { signature: "old sig" }
  });
  await h.profileReview.tick();
  assert.ok(await h.profileReview.getPending(10, "signature"));
  await h.profileReview.purgeUser({ uid: 10 });
  assert.equal(await h.profileReview.getPending(10, "signature"), null);
});

test("provider errors retry once and then fail closed into pending queue", async () => {
  const h = harness();
  h.setVerdict(async () => ({
    verdict: "ERROR",
    score: 0,
    reasons: ["Timeout"],
    categories: [],
    model: "m1"
  }));
  const bob = h.users.get("11")!;
  bob.signature = "some signature";
  await h.profileReview.enqueue({
    uid: 11,
    data: { uid: 11, signature: "some signature" },
    fields: ["signature"],
    oldData: { signature: "" }
  });
  await h.profileReview.tick();
  assert.equal(await h.profileReview.getPending(11, "signature"), null);
  const st = await h.profileReview.state(11, "signature");
  assert.equal(st?.retries, 1);

  const originalNow = Date.now;
  try {
    Date.now = () => originalNow() + 60000;
    await h.profileReview.tick();
  } finally {
    Date.now = originalNow;
  }
  const pendingSig = await h.profileReview.getPending(11, "signature");
  assert.ok(pendingSig);
  assert.equal(pendingSig.verdict, "ERROR");
});

test("pending profile notifications use groups.GLOBAL_MODERATORS when provided", async () => {
  const h = harness({ globalModeratorsGroup: "global-moderators" });
  h.setVerdict(async () => ({
    verdict: "SUSPICIOUS",
    score: 0.65,
    reasons: ["Suspicious bio"],
    categories: ["spam"],
    model: "m1"
  }));
  const alice = h.users.get("10")!;
  alice.aboutme = "visit sketchy.example";
  await h.profileReview.enqueue({
    uid: 10,
    data: { uid: 10, aboutme: "visit sketchy.example" },
    fields: ["aboutme"],
    oldData: { aboutme: "old bio" }
  });
  await h.profileReview.tick();
  assert.ok(
    h.notices.some(
      (n) => n.groups?.includes("administrators") && n.groups.includes("global-moderators")
    )
  );
});
