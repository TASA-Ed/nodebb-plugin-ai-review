import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createModuleGraph, deferred } from "./helpers.js";
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

type Id = number | string;
interface DbRecord {
  [key: string]: unknown;
  pid: Id;
  tid: Id;
  uid: Id;
  editor: Id;
  content: string;
  sourceContent: string;
  edited: number;
  deleted: number;
  cid: Id;
  mainPid: Id;
  title: string;
  tags: string;
}
interface Snapshot {
  pid: Id;
  tid: Id;
  cid: Id;
  uid: Id;
  content: string;
  title: string;
  tags: string[];
  revision: string;
  edited: number;
}
interface Verdict {
  verdict: string;
  score: number;
  reasons: string[];
  model?: string;
}
interface HistoryEntry {
  edited: number;
  before: Snapshot;
}
interface DiffEntry {
  title: string;
  tags: string;
  before: Snapshot;
}
interface Notice {
  [key: string]: unknown;
}
interface EditData {
  pid: Id;
  uid: Id;
  content: string;
  title: string;
  tags?: string[];
}
interface Database {
  objectCache: { del(): void };
  client: {
    set(key: string, owner: string, options: { PX: number }): Promise<string | null>;
    eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<number>;
  };
  get(key: string): Promise<string | number | null>;
  set(key: string, value: string | number): Promise<void>;
  delete(key: string): Promise<void>;
  increment(key: string): Promise<number>;
  getObject(key: string): Promise<DbRecord | null>;
  getObjects(keys: string[]): Promise<(DbRecord | null)[]>;
  setObject(key: string, value: Partial<DbRecord>): Promise<void>;
  sortedSetAdd(key: string, score: number, member: Id): Promise<void>;
  sortedSetRemove(key: string, member: Id): Promise<void>;
  sortedSetScore(key: string, member: Id): Promise<number | null>;
  sortedSetCard(key: string): Promise<number>;
  getSortedSetRevRange(key: string, start: number, end: number): Promise<string[]>;
  getSortedSetRangeByScore(
    key: string,
    start: number,
    count: number,
    min: number | string,
    max: number | string
  ): Promise<string[]>;
}
interface PostHost {
  getPostData(pid: Id): Promise<DbRecord | null>;
  tools: { delete(uid: Id, pid: Id): Promise<void> };
  diffs: {
    list(pid: Id): Promise<string[]>;
    get(pid: Id, since: number): Promise<DiffEntry[]>;
    restore(pid: Id, since: number, uid: Id): Promise<unknown>;
    save?: (data: {
      pid: Id;
      uid: Id;
      edited: number;
      oldContent: string;
      newContent: string;
      topic: {
        renamed: boolean;
        oldTitle: string;
        tagsupdated: boolean;
        oldTags: { value: string }[];
      };
    }) => Promise<void>;
  };
  edit(data: EditData): Promise<unknown>;
  getPostSummaryByPids?: (pids: Id[]) => Promise<unknown[]>;
}
interface Host {
  db: Database;
  nconf: { get(key: string): string | boolean };
  meta: { config: { enablePostHistory: number } };
  winston: { warn(): void };
  user: {
    isAdministrator(uid: Id): Promise<boolean>;
    isGlobalModerator(uid: Id): Promise<boolean>;
  };
  groups?: { GLOBAL_MODERATORS?: string };
  privileges: {
    posts: { canEdit(pid: Id, uid: Id): Promise<{ flag: boolean }> };
    categories: { isAdminOrMod(cid: Id, uid: Id): Promise<boolean> };
  };
  categories: { getModerators(): Promise<{ uid: number }[]> };
  notifications: {
    create(value: Notice): Promise<Notice>;
    push(notice: Notice, uids: Id[]): Promise<void>;
    pushGroups(notice: Notice, groups: string[]): Promise<void>;
  };
  topics: {
    getTopicFields(
      tid: Id
    ): Promise<(Omit<DbRecord, "tags"> & { tags: { value: string }[] }) | null>;
    getTopicField(tid: Id, field: string): Promise<unknown>;
  };
  posts: PostHost;
}
interface EnqueueInput {
  post: Partial<DbRecord> & {
    changed?: boolean;
    topic?: { renamed: boolean; tagsupdated: boolean };
  };
  uid: Id;
}
interface PendingRecord extends Verdict {
  revision: string;
  content: string;
  rollbackFailure?: string;
  rolledBack?: boolean;
}
interface ModuleApis {
  editReview: {
    current(pid: Id): Promise<Snapshot>;
    enqueue(data: EnqueueInput): Promise<unknown>;
    tick(): Promise<void>;
    purge(data: { posts: { pid: Id }[] }): Promise<void>;
    state(pid: Id): Promise<{ retries: number }>;
  };
  pending: {
    get(pid: Id): Promise<PendingRecord>;
    list(uid: Id): Promise<{ items: PendingRecord[] }>;
    act(pid: Id, action: string, uid: Id, revision: string): Promise<unknown>;
  };
  locks: {
    withLock<T>(name: string, fn: () => Promise<T>, options?: { leaseMs: number }): Promise<T>;
    withSlot<T>(max: number, fn: () => Promise<T>): Promise<{ acquired: boolean; value?: T }>;
  };
  audit: {
    record(entry: {
      pid: Id;
      kind: string;
      verdict: string;
      reasons: string[];
      apiKey: string;
      endpoint: string;
      authorization: string;
    }): Promise<unknown>;
    list(): Promise<{ items: { reasons: string[] }[] }>;
  };
}
interface Harness {
  db: Database;
  config: {
    debounceSeconds: number;
    timeoutMs: number;
    maxConcurrency: number;
    reviewerUid: number;
    suspiciousEditAction: string;
    model: string;
    editEnabled: boolean;
  };
  host: Host;
  calls: Snapshot[];
  restores: { pid: Id; since: number; uid: Id }[];
  sent: { notice: Notice; uids?: Id[]; groups?: string[] }[];
  load<K extends keyof ModuleApis>(name: K): ModuleApis[K];
  setVerdict(fn: (context: Snapshot) => Promise<Verdict>): void;
  setPrimary(value: boolean): void;
  setExempt(value: boolean): void;
}
interface RpcRequest {
  rpc: string;
  method: string;
  args: unknown[];
}
interface RpcReply {
  reply: string;
  error?: string;
  value: unknown;
}
interface WorkerCommand {
  id: string;
  action: string;
  edited?: number;
}
interface WorkerDone {
  done: string;
  error?: string;
}
function memoryDatabase(): Database {
  const values = new Map<string, string | number>();
  const objects = new Map<string, DbRecord>();
  const sets = new Map<string, Map<string, number>>();
  const leases = new Map<string, { owner: string; until: number }>();
  const live = (key: string) => {
    const lease = leases.get(key);
    if (lease && lease.until <= Date.now()) {
      leases.delete(key);
      return null;
    }
    return lease;
  };
  const range = (key: string, start: number, end: number, reverse = false) => {
    const entries = [...(sets.get(key) || new Map<string, number>()).entries()].sort(
      (a, b) => a[1] - b[1]
    );
    if (reverse) entries.reverse();
    return entries.slice(start, end === -1 ? undefined : end + 1).map(([pid]) => pid);
  };
  return {
    objectCache: { del() {} },
    client: {
      async set(key, owner, options) {
        if (live(key)) return null;
        leases.set(key, { owner, until: Date.now() + options.PX });
        return "OK";
      },
      async eval(script, { keys, arguments: args }) {
        const entry = live(keys[0]);
        if (!entry || entry.owner !== args[0]) return 0;
        if (script.includes("PEXPIRE")) entry.until = Date.now() + Number(args[1]);
        else leases.delete(keys[0]);
        return 1;
      }
    },
    async get(key) {
      return values.get(key) ?? null;
    },
    async set(key, value) {
      values.set(key, value);
    },
    async delete(key) {
      values.delete(key);
      objects.delete(key);
    },
    async increment(key) {
      const next = Number(values.get(key) || 0) + 1;
      values.set(key, next);
      return next;
    },
    async getObject(key) {
      const value = objects.get(key);
      return value ? structuredClone(value) : null;
    },
    async getObjects(keys) {
      return await Promise.all(keys.map((key) => this.getObject(key)));
    },
    async setObject(key, value) {
      objects.set(key, { ...objects.get(key), ...structuredClone(value) } as DbRecord);
    },
    async sortedSetAdd(key, score, member) {
      if (!sets.has(key)) sets.set(key, new Map());
      sets.get(key)!.set(String(member), Number(score));
    },
    async sortedSetRemove(key, member) {
      sets.get(key)?.delete(String(member));
    },
    async sortedSetScore(key, member) {
      return sets.get(key)?.get(String(member)) ?? null;
    },
    async sortedSetCard(key) {
      return sets.get(key)?.size || 0;
    },
    async getSortedSetRevRange(key, start, end) {
      return range(key, start, end, true);
    },
    async getSortedSetRangeByScore(key, start, count, min, max) {
      return range(key, 0, -1)
        .filter((pid) => sets.get(key)!.get(pid)! <= Number(max))
        .slice(start, count === -1 ? undefined : start + count);
    }
  };
}

function harness(db: Database = memoryDatabase()): Harness {
  const config = {
    debounceSeconds: 60,
    timeoutMs: 50,
    maxConcurrency: 4,
    reviewerUid: 99,
    suspiciousEditAction: "keep",
    model: "test",
    editEnabled: true
  };
  const calls: Snapshot[] = [];
  const restores: Harness["restores"] = [];
  const sent: Harness["sent"] = [];
  let classify: (context: Snapshot) => Promise<Verdict> = async () => ({
    verdict: "NORMAL",
    score: 0.1,
    reasons: ["safe"],
    model: "test"
  });
  let primary = true;
  let exempt = false;
  const host: Host = {
    db,
    nconf: { get: (key) => (key === "database" ? "redis" : primary) },
    meta: { config: { enablePostHistory: 1 } },
    winston: { warn() {} },
    user: {
      isAdministrator: async (uid) => Number(uid) === 1,
      isGlobalModerator: async (uid) => [2, 99].includes(Number(uid))
    },
    privileges: {
      posts: { canEdit: async (pid, uid) => ({ flag: Number(uid) === 99 }) },
      categories: { isAdminOrMod: async (cid, uid) => Number(uid) === 3 && Number(cid) === 10 }
    },
    categories: { getModerators: async () => [{ uid: 3 }] },
    notifications: {
      create: async (value) => value,
      push: async (notice, uids) => {
        sent.push({ notice, uids });
      },
      pushGroups: async (notice, groups) => {
        sent.push({ notice, groups });
      }
    },
    topics: {
      getTopicFields: async (tid) => {
        const topic = await db.getObject(`topic:${tid}`);
        return topic
          ? {
              ...topic,
              tags: (JSON.parse(topic.tags || "[]") as string[]).map((value) => ({ value }))
            }
          : null;
      },
      getTopicField: async (tid, field) => (await db.getObject(`topic:${tid}`))?.[field]
    },
    posts: {
      getPostData: async (pid) => db.getObject(`post:${pid}`),
      tools: { delete: async (uid, pid) => db.setObject(`post:${pid}`, { deleted: 1 }) },
      diffs: {
        list: async (pid) =>
          (JSON.parse(String((await db.get(`history:${pid}`)) || "[]")) as HistoryEntry[])
            .map((item) => String(item.edited))
            .reverse(),
        get: async (pid, since) =>
          (JSON.parse(String((await db.get(`history:${pid}`)) || "[]")) as HistoryEntry[])
            .filter((item) => item.edited > since)
            .reverse()
            .map((item) => ({
              title: item.before.title,
              tags: item.before.tags.join(","),
              before: item.before
            })),
        restore: async (pid, since, uid) => {
          restores.push({ pid, since, uid });
          const diffs = await host.posts.diffs.get(pid, since);
          const before = diffs.at(-1)!.before;
          return await host.posts.edit({
            pid,
            uid,
            content: before.content,
            title: before.title,
            tags: before.tags.length ? before.tags : undefined
          });
        }
      },
      edit: async (data) => {
        const post = await db.getObject(`post:${data.pid}`);
        assert.ok(post);
        const edited = Math.max(Date.now(), Number(post.edited) + 1);
        await db.setObject(`post:${data.pid}`, {
          content: data.content,
          sourceContent: "",
          editor: data.uid,
          edited
        });
        await db.setObject(`topic:${post.tid}`, {
          title: data.title,
          ...(data.tags ? { tags: JSON.stringify(data.tags) } : {})
        });
        const updated = await db.getObject(`post:${data.pid}`);
        await load("editReview").enqueue({ post: { ...updated, changed: true }, uid: data.uid });
        return { post: updated, topic: await host.topics.getTopicFields(post.tid) };
      }
    }
  };
  const loadGraph = createModuleGraph({
    "./host": host,
    "./settings": { load: async () => config },
    "./scope": {
      exempt: async () => exempt,
      context: async (uid: Id, value: Snapshot) => ({ ...value, uid })
    },
    "./classifier": {
      classify: async (context: Snapshot, _config: unknown, options: { edit: boolean }) => {
        assert.equal(options.edit, false, "the durable workflow owns its single retry");
        calls.push(context);
        await db.increment("classifications");
        return await classify(context);
      }
    }
  });
  const load = <K extends keyof ModuleApis>(name: K): ModuleApis[K] =>
    loadGraph<ModuleApis[K]>(name);
  return {
    db,
    config,
    host,
    calls,
    restores,
    sent,
    load,
    setVerdict: (fn) => {
      classify = fn;
    },
    setPrimary: (value) => {
      primary = value;
    },
    setExempt: (value) => {
      exempt = value;
    }
  };
}

async function seed(h: Harness, pid = 7, cid = 10) {
  await h.db.setObject(`post:${pid}`, {
    pid,
    tid: pid,
    uid: 8,
    editor: 8,
    content: "original",
    edited: 100,
    deleted: 0
  });
  await h.db.setObject(`topic:${pid}`, { cid, mainPid: pid, title: "original title", tags: "[]" });
}

async function edit(
  h: Harness,
  {
    pid = 7,
    content = "changed",
    title = "changed title",
    tags = ["changed"],
    edited = 200,
    changed = true,
    renamed = true,
    tagsupdated = true
  } = {}
) {
  const previous = await h.load("editReview").current(pid);
  const history = JSON.parse(String((await h.db.get(`history:${pid}`)) || "[]")) as HistoryEntry[];
  history.push({ edited, before: previous });
  await h.db.set(`history:${pid}`, JSON.stringify(history));
  await h.db.setObject(`post:${pid}`, { content, edited, editor: 8 });
  await h.db.setObject(`topic:${pid}`, { title, tags: JSON.stringify(tags) });
  await h.load("editReview").enqueue({
    post: {
      ...(await h.db.getObject(`post:${pid}`)),
      cid: previous.cid,
      changed,
      topic: { renamed, tagsupdated }
    },
    uid: 8
  });
}

async function mature(h: Harness, pid = 7) {
  const key = `ai-review:edit:state:${pid}`;
  const value = JSON.parse(String(await h.db.get(key))) as { due: number };
  value.due = Date.now() - 1;
  await h.db.set(key, JSON.stringify(value));
  await h.db.sortedSetAdd("ai-review:edit:due", value.due, pid);
}

if (process.env.AI_REVIEW_TEST_WORKER === "1") {
  const responses = new Map<
    string,
    { resolve(value: unknown): void; reject(reason: unknown): void }
  >();
  const rpc = (method: string, args: unknown[]) => {
    const result = deferred<unknown>();
    const id = randomUUID();
    responses.set(id, result);
    process.send!({ rpc: id, method, args });
    return result.promise;
  };
  const target: Record<string, unknown> = {
    objectCache: { del() {} },
    client: new Proxy(
      {},
      {
        get:
          (_, method) =>
          (...args: unknown[]) =>
            rpc(`client.${String(method)}`, args)
      }
    )
  };
  const db = new Proxy(target, {
    get: (target, method) =>
      method in target ? target[String(method)] : (...args: unknown[]) => rpc(String(method), args)
  }) as unknown as Database;
  const h = harness(db);
  process.on("message", async (raw) => {
    const message = raw as RpcReply | WorkerCommand;
    if ("reply" in message) {
      const response = responses.get(message.reply);
      assert.ok(response);
      responses.delete(message.reply);
      if (message.error) response.reject(new Error(message.error));
      else response.resolve(message.value);
      return;
    }
    try {
      if (message.action === "enqueue") {
        await h.load("editReview").enqueue({
          post: { pid: 7, tid: 7, cid: 10, changed: true, edited: message.edited },
          uid: 8
        });
      } else if (message.action === "tick") {
        await h.load("editReview").tick();
      } else if (message.action === "hold") {
        await h.load("locks").withLock(
          "crash-proof",
          async () => {
            process.send!({ done: message.id });
            await deferred().promise;
          },
          { leaseMs: 1000 }
        );
      }
      process.send!({ done: message.id });
    } catch (error) {
      process.send!({
        done: message.id,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  });
} else {
  test("native NodeBB diff replay restores all three edits including an empty original tag list", async (t) => {
    const nativePath = path.resolve(
      process.env.NODEBB_ROOT || path.join(__dirname, "..", "..", "nodebb"),
      "src/posts/diffs.js"
    );
    if (!fs.existsSync(nativePath)) {
      t.skip("Set NODEBB_ROOT to run the native NodeBB history integration");
      return;
    }
    const nativeRequire = createRequire(nativePath);
    const h = harness();
    await seed(h);
    const lists = new Map<string, string[]>();
    const nativeDb = {
      ...h.db,
      getListRange: async (key: string) => [...(lists.get(key) || [])],
      listLength: async (key: string) => (lists.get(key) || []).length,
      listPrepend: async (key: string, value: unknown) => {
        lists.set(key, [String(value), ...(lists.get(key) || [])]);
      }
    };
    h.host.posts.getPostSummaryByPids = async (pids) =>
      Promise.all(
        pids.map(async (pid) => ({
          ...(await h.db.getObject(`post:${pid}`)),
          topic: await h.host.topics.getTopicFields(pid)
        }))
      );
    const nativeModule: { exports: unknown } = { exports: {} };
    vm.runInThisContext(
      `(function (require, module, exports) {${fs.readFileSync(nativePath, "utf8")}\n})`,
      { filename: nativePath }
    )(
      (name: string) => {
        if (name === "../database") return nativeDb;
        if (name === "../meta") return h.host.meta;
        if (name === "../plugins")
          return { hooks: { fire: async (_name: string, data: unknown) => data } };
        if (name === "../topics") return { getTagData: (tags: unknown) => tags };
        return nativeRequire(name);
      },
      nativeModule,
      nativeModule.exports
    );
    (nativeModule.exports as (posts: PostHost) => void)(h.host.posts);
    h.setVerdict(async () => ({ verdict: "ABNORMAL", score: 1, reasons: ["spam"] }));
    for (const edited of [200, 300, 400]) {
      const before = await h.load("editReview").current(7);
      const content = `body ${edited}`;
      await h.db.setObject("post:7", { edited, content });
      await h.db.setObject("topic:7", {
        title: `title ${edited}`,
        tags: JSON.stringify([`tag-${edited}`])
      });
      assert.ok(h.host.posts.diffs.save);
      await h.host.posts.diffs.save({
        pid: 7,
        uid: 8,
        edited,
        oldContent: before.content,
        newContent: content,
        topic: {
          renamed: true,
          oldTitle: before.title,
          tagsupdated: true,
          oldTags: before.tags.map((value) => ({ value }))
        }
      });
      await h
        .load("editReview")
        .enqueue({ post: { pid: 7, tid: 7, cid: 10, changed: true, edited }, uid: 8 });
    }
    await mature(h);
    await h.load("editReview").tick();
    assert.equal(h.calls.length, 1);
    const restored = await h.load("editReview").current(7);
    assert.equal(restored.content, "original");
    assert.equal(restored.title, "original title");
    assert.deepEqual(restored.tags, []);
    assert.equal(await h.db.sortedSetCard("ai-review:edit:due"), 0);
  });

  test("three continuous edits review latest content once and restore first-window body/title/empty tags", async () => {
    const h = harness();
    await seed(h);
    h.setVerdict(async () => ({ verdict: "ABNORMAL", score: 1, reasons: ["spam"], model: "test" }));
    await edit(h, { edited: 200 });
    await edit(h, { edited: 300, content: "second", title: "second title", tags: ["second"] });
    await edit(h, { edited: 400, content: "third", title: "third title", tags: ["third"] });
    assert.equal(await h.db.get("ai-review:edit:since:7"), "200");
    await h.load("editReview").tick();
    assert.equal(h.calls.length, 0);
    await mature(h);
    await h.load("editReview").tick();
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0].content, "third");
    assert.equal(h.calls[0].title, "third title");
    assert.deepEqual(h.restores, [{ pid: 7, since: 199, uid: 99 }]);
    const restored = await h.load("editReview").current(7);
    assert.equal(restored.content, "original");
    assert.equal(restored.title, "original title");
    assert.deepEqual(restored.tags, []);
    assert.equal(await h.db.sortedSetCard("ai-review:edit:due"), 0);
    assert.equal(await h.db.get("ai-review:edit:since:7"), null);
    assert.ok(h.sent.some((item) => item.uids?.includes(8)));
  });

  test("title/tag-only edits enqueue, unchanged edits and bot edits do not", async () => {
    const h = harness();
    await seed(h);
    await edit(h, { content: "original", changed: false });
    assert.equal(await h.db.sortedSetCard("ai-review:edit:due"), 1);
    await h.load("editReview").purge({ posts: [{ pid: 7 }] });
    await h.load("editReview").enqueue({ post: { pid: 7, changed: false }, uid: 8 });
    await h.load("editReview").enqueue({ post: { pid: 7, changed: true }, uid: 99 });
    assert.equal(await h.db.sortedSetCard("ai-review:edit:due"), 0);
  });

  test("pending edit notifications target groups.GLOBAL_MODERATORS when provided and fall back on older hosts", async () => {
    for (const [globalMods, expected] of [
      ["global-moderators", "global-moderators"],
      [undefined, "Global Moderators"]
    ] as const) {
      const h = harness();
      if (globalMods) h.host.groups = { GLOBAL_MODERATORS: globalMods };
      await seed(h);
      h.setVerdict(async () => ({ verdict: "SUSPICIOUS", score: 0.6, reasons: ["review"] }));
      await edit(h);
      await mature(h);
      await h.load("editReview").tick();
      assert.ok(
        h.sent.some(
          (item) => item.groups?.includes("administrators") && item.groups.includes(expected)
        )
      );
    }
  });

  test("an edit during AI review preserves newer due/generation and refuses stale rollback", async () => {
    const h = harness();
    await seed(h);
    await edit(h);
    await mature(h);
    const started = deferred();
    const result = deferred<Verdict>();
    h.setVerdict(async () => {
      started.resolve();
      return await result.promise;
    });
    const reviewing = h.load("editReview").tick();
    await started.promise;
    await edit(h, { edited: 300, content: "newer content" });
    const next = await h.db.get("ai-review:edit:state:7");
    result.resolve({ verdict: "ABNORMAL", score: 1, reasons: [] });
    await reviewing;
    assert.equal(h.restores.length, 0);
    assert.equal(await h.db.get("ai-review:edit:state:7"), next);
    assert.equal(await h.db.get("ai-review:edit:since:7"), "200");
    assert.equal((await h.load("editReview").current(7)).content, "newer content");
  });

  test("ERROR retries once durably then becomes pending; NORMAL clears superseded pending", async () => {
    const h = harness();
    await seed(h);
    h.setVerdict(async () => ({ verdict: "ERROR", score: 0, reasons: ["unavailable"] }));
    await edit(h);
    await mature(h);
    await h.load("editReview").tick();
    assert.equal((await h.load("editReview").state(7)).retries, 1);
    assert.equal(await h.load("pending").get(7), null);
    await mature(h);
    await h.load("editReview").tick();
    assert.equal((await h.load("pending").get(7)).verdict, "ERROR");
    assert.equal(h.calls.length, 2);
    h.setVerdict(async () => ({ verdict: "NORMAL", score: 0, reasons: [] }));
    await edit(h, { edited: 400 });
    await mature(h);
    await h.load("editReview").tick();
    assert.equal(await h.load("pending").get(7), null);
  });

  test("history disabled falls back to pending and moderation is category-scoped and revision-guarded", async () => {
    const h = harness();
    await seed(h);
    h.host.meta.config.enablePostHistory = 0;
    h.setVerdict(async () => ({ verdict: "ABNORMAL", score: 1, reasons: ["spam"] }));
    await edit(h);
    await mature(h);
    await h.load("editReview").tick();
    const record = await h.load("pending").get(7);
    assert.equal(record.rollbackFailure, "history-unavailable");
    assert.equal((await h.load("pending").list(4)).items.length, 0);
    assert.equal((await h.load("pending").list(3)).items.length, 1);
    assert.equal((await h.load("pending").list(2)).items.length, 1);
    await assert.rejects(h.load("pending").act(7, "delete", 4, record.revision), /no-privileges/);
    await assert.rejects(h.load("pending").act(7, "approve", 3, "old"), /stale-edit/);
    await assert.rejects(
      h.load("pending").act(7, "rollback", 3, record.revision),
      /history-unavailable/
    );
    await h.load("pending").act(7, "approve", 3, record.revision);
    assert.equal(await h.load("pending").get(7), null);
  });

  test("manual rollback uses bot, deletion uses actor, and a pending newer edit blocks both", async () => {
    const h = harness();
    await seed(h);
    h.setVerdict(async () => ({ verdict: "SUSPICIOUS", score: 0.6, reasons: ["review"] }));
    await edit(h);
    await mature(h);
    await h.load("editReview").tick();
    let record = await h.load("pending").get(7);
    await h.load("pending").act(7, "rollback", 3, record.revision);
    assert.equal(h.restores[0].uid, 99);
    assert.equal((await h.load("editReview").current(7)).content, "original");
    await edit(h, { edited: Date.now() + 1 });
    await mature(h);
    await h.load("editReview").tick();
    record = await h.load("pending").get(7);
    await edit(h, { edited: Date.now() + 2, content: "newer" });
    await assert.rejects(h.load("pending").act(7, "delete", 3, record.revision), /stale-edit/);
    assert.equal((await h.db.getObject("post:7"))!.deleted, 0);
    await mature(h);
    await h.load("editReview").tick();
    record = await h.load("pending").get(7);
    await h.load("pending").act(7, "delete", 3, record.revision);
    assert.equal((await h.db.getObject("post:7"))!.deleted, 1);
    assert.equal(await h.load("pending").get(7), null);
  });

  test("suspicious rollback remains pending at restored revision and a missing bot fails closed", async () => {
    const h = harness();
    await seed(h);
    h.config.suspiciousEditAction = "rollback";
    h.setVerdict(async () => ({ verdict: "SUSPICIOUS", score: 0.6, reasons: ["review"] }));
    await edit(h);
    await mature(h);
    await h.load("editReview").tick();
    const record = await h.load("pending").get(7);
    assert.equal(record.rolledBack, true);
    assert.equal(record.revision, (await h.load("editReview").current(7)).revision);
    assert.equal(record.content, "changed");
    await h.load("pending").act(7, "approve", 2, record.revision);
    h.config.reviewerUid = 0;
    h.setVerdict(async () => ({ verdict: "ABNORMAL", score: 1, reasons: ["spam"] }));
    await edit(h, { edited: Date.now() + 1 });
    await mature(h);
    await h.load("editReview").tick();
    assert.equal((await h.load("pending").get(7)).rollbackFailure, "reviewer-unavailable");
  });

  test("audit persists allowed moderation fields but never arbitrary credentials", async () => {
    const h = harness();
    await h.load("audit").record({
      pid: 7,
      kind: "edit",
      verdict: "ERROR",
      reasons: ["safe"],
      apiKey: "secret",
      endpoint: "credential-url",
      authorization: "Bearer secret"
    });
    const result = await h.load("audit").list();
    assert.equal(result.items.length, 1);
    assert.deepEqual(result.items[0].reasons, ["safe"]);
    assert.equal(JSON.stringify(result).includes("secret"), false);
    assert.equal(JSON.stringify(result).includes("credential-url"), false);
  });

  test("purge discards active verdict and cleans due/since/pending; secondary never polls", async () => {
    const h = harness();
    await seed(h);
    await edit(h);
    await mature(h);
    h.setPrimary(false);
    await h.load("editReview").tick();
    assert.equal(h.calls.length, 0);
    h.setPrimary(true);
    const started = deferred();
    const result = deferred<Verdict>();
    h.setVerdict(async () => {
      started.resolve();
      return await result.promise;
    });
    const reviewing = h.load("editReview").tick();
    await started.promise;
    await h.load("editReview").purge({ posts: [{ pid: 7 }] });
    result.resolve({ verdict: "SUSPICIOUS", score: 0.6, reasons: [] });
    await reviewing;
    assert.equal(await h.db.get("ai-review:edit:state:7"), null);
    assert.equal(await h.db.get("ai-review:edit:since:7"), null);
    assert.equal(await h.load("pending").get(7), null);
  });

  test("provider slot saturation is immediate and thrown callbacks release their lease", async () => {
    const h = harness();
    const entered = deferred();
    const release = deferred();
    const first = h.load("locks").withSlot(1, async () => {
      entered.resolve();
      await release.promise;
      return 42;
    });
    await entered.promise;
    assert.deepEqual(await h.load("locks").withSlot(1, async () => 0), { acquired: false });
    release.resolve();
    assert.deepEqual(await first, { acquired: true, value: 42 });
    await assert.rejects(
      h.load("locks").withSlot(1, async () => {
        throw new Error("provider failed");
      }),
      /provider failed/
    );
    assert.equal((await h.load("locks").withSlot(1, async () => 7)).value, 7);
  });

  test(
    "two real processes share durable debounce and recover a killed lock holder",
    { timeout: 15000 },
    async (t) => {
      // The IPC broker provides Redis atomic command semantics; each child has
      // its own modules, heap, poller and lock owner, with no shared JS mutex.
      const db = memoryDatabase();
      const h = harness(db);
      await seed(h);
      await db.setObject("post:7", { content: "latest", edited: 300 });
      const workers: ChildProcess[] = [];
      function worker() {
        const child = fork(__filename, [], {
          env: { ...process.env, AI_REVIEW_TEST_WORKER: "1" },
          execArgv: process.execArgv,
          stdio: ["ignore", "ignore", "pipe", "ipc"]
        });
        workers.push(child);
        const commands = new Map<string, { resolve(): void; reject(reason: unknown): void }>();
        child.on("message", async (raw) => {
          const message = raw as RpcRequest | WorkerDone;
          if ("rpc" in message) {
            try {
              const [first, second] = message.method.split(".");
              const target = second ? (db as unknown as Record<string, unknown>)[first] : db;
              const methods = target as Record<string, (...args: unknown[]) => Promise<unknown>>;
              const value = await methods[second || first].apply(target, message.args);
              if (child.connected) child.send({ reply: message.rpc, value });
            } catch (error) {
              if (child.connected)
                child.send({
                  reply: message.rpc,
                  error: error instanceof Error ? error.message : String(error)
                });
            }
          } else if ("done" in message) {
            const command = commands.get(message.done);
            assert.ok(command);
            commands.delete(message.done);
            if (message.error) command.reject(new Error(message.error));
            else command.resolve();
          }
        });
        child.on("error", (error) => {
          for (const command of commands.values()) command.reject(error);
        });
        child.on("exit", () => {
          for (const command of commands.values()) command.reject(new Error("worker exited"));
        });
        return {
          child,
          run: (action: string, data: { edited?: number } = {}) => {
            const result = deferred();
            const id = randomUUID();
            commands.set(id, result);
            child.send({ id, action, ...data });
            return result.promise;
          }
        };
      }
      t.after(() => {
        for (const child of workers) child.kill();
      });
      const a = worker();
      const b = worker();
      await Promise.all([a.run("enqueue", { edited: 200 }), b.run("enqueue", { edited: 300 })]);
      assert.equal(await db.get("ai-review:edit:since:7"), "200");
      assert.equal(await db.sortedSetCard("ai-review:edit:due"), 1);
      await mature(h);
      await Promise.all([a.run("tick"), b.run("tick")]);
      assert.equal(await db.get("classifications"), 1);
      assert.equal(await db.sortedSetCard("ai-review:edit:due"), 0);
      await a.run("hold");
      const exited = deferred();
      a.child.once("exit", () => exited.resolve());
      a.child.kill();
      await exited.promise;
      assert.equal(
        await h.load("locks").withLock("crash-proof", async () => "recovered", { leaseMs: 1000 }),
        "recovered"
      );
    }
  );
}
