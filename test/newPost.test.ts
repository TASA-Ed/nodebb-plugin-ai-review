import { test } from "node:test";
import assert from "node:assert/strict";
import { createModuleGraph, deferred } from "./helpers.js";
type Id = number | string;
interface PostData {
  uid?: Id;
  tid?: Id;
  pid?: Id;
  cid?: Id;
  crosspostCid?: Id;
  content?: string;
  rawContent?: string;
  aiReview?: string;
  fromQueue?: boolean;
}
interface QueueEntry {
  id?: string;
  uid?: Id;
  pid?: Id;
  type?: string;
  data: PostData;
  aiReview?: string;
  aiReviewPending?: string;
  aiReviewNativeQueue?: string;
  aiReviewRemoteTid?: string;
}
interface NewPostApi {
  shouldQueue(input: {
    uid: Id;
    data: PostData;
    shouldQueue: boolean;
  }): Promise<{ shouldQueue: boolean }>;
  save(input: QueueEntry): Promise<QueueEntry>;
  queued(entry: QueueEntry): Promise<void>;
  get(input: {
    posts: QueueEntry[];
  }): Promise<{ posts: (QueueEntry & { data: PostData & { content: string } })[] }>;
  prepareQueue(input: { data: QueueEntry }): Promise<{ data: QueueEntry }>;
  approved(input: { data: QueueEntry }): Promise<void>;
  removed(input: { data: QueueEntry }): Promise<void>;
  remoteTopic(data: PostData): Promise<PostData>;
  remoteReply(data: PostData): Promise<PostData>;
  tick(): Promise<void>;
}
interface FixtureState {
  verdict: string;
  calls: number;
  exempt: boolean;
  reviewRemote: boolean;
  isPrimary: boolean;
  audit: { queueId?: Id; action: string; verdict?: string; pid?: Id }[];
  queue: Map<string, QueueEntry>;
  submitted: QueueEntry[];
  removed: QueueEntry[];
  cacheDeletes: string[];
  values: Map<string, string>;
  sets: Map<string, Map<string, number>>;
  classifyHook?: () => Promise<{
    verdict: string;
    score: number;
    reasons: string[];
    categories: string[];
    model: string;
  }>;
}

function fixture() {
  let seq = 0;
  const state: FixtureState = {
    verdict: "NORMAL",
    calls: 0,
    exempt: false,
    reviewRemote: true,
    isPrimary: true,
    audit: [],
    queue: new Map(),
    submitted: [],
    removed: [],
    cacheDeletes: [],
    values: new Map(),
    sets: new Map()
  };

  const setMap = (key: string) => {
    let entries = state.sets.get(key);
    if (!entries) {
      entries = new Map();
      state.sets.set(key, entries);
    }
    return entries;
  };

  async function enqueueItem(
    data: PostData,
    type = data.crosspostCid !== undefined
      ? "crosspost"
      : data.tid !== undefined
        ? "reply"
        : "topic"
  ) {
    seq += 1;
    const id = `${type}-${seq}`;
    const envelope = await api.save({ id, uid: data.uid, type, data });
    state.queue.set(id, { ...envelope, data: { ...envelope.data } });
    await api.queued(envelope);
    return envelope;
  }

  const dependencies: Record<string, unknown> = {
    "./host": {
      db: {
        objectCache: { del: () => {} },
        get: async (key: string) => state.values.get(key) ?? null,
        set: async (key: string, value: string) => {
          state.values.set(key, value);
        },
        delete: async (key: string) => {
          state.values.delete(key);
        },
        setObjectField: async (key: string, field: string, value: unknown) => {
          const id = key.replace(/^post:queue:/, "");
          const item = state.queue.get(id);
          if (item) (item as unknown as Record<string, unknown>)[field] = value;
        },
        deleteObjectField: async (key: string, field: string) => {
          const id = key.replace(/^post:queue:/, "");
          const item = state.queue.get(id);
          if (item) delete (item as unknown as Record<string, unknown>)[field];
        },
        sortedSetAdd: async (key: string, score: number, value: Id) => {
          setMap(key).set(String(value), score);
        },
        sortedSetRemove: async (key: string, value: Id) => {
          setMap(key).delete(String(value));
        },
        sortedSetScore: async (key: string, value: Id) => setMap(key).get(String(value)) ?? null,
        getSortedSetRangeByScore: async (
          key: string,
          start: number,
          count: number,
          _min: string | number,
          max: number
        ) =>
          Array.from(setMap(key).entries())
            .filter(([, score]) => score <= max)
            .sort((a, b) => a[1] - b[1])
            .slice(start, start + count)
            .map(([member]) => member)
      },
      cache: {
        del: (key: string) => {
          state.cacheDeletes.push(key);
        }
      },
      nconf: { get: (key: string) => (key === "isPrimary" ? state.isPrimary : undefined) },
      winston: { warn: () => {} },
      topics: { getTopicField: async () => 2 },
      posts: {
        addToQueue: async (data: PostData) => enqueueItem(data),
        getFromQueue: async (id: Id) => {
          const item = state.queue.get(String(id));
          return item ? { ...item, data: { ...item.data, fromQueue: true } } : null;
        },
        submitFromQueue: async (id: Id) => {
          const item = state.queue.get(String(id));
          if (!item) return null;
          const prepared = await api.prepareQueue({
            data: { ...item, data: { ...item.data, fromQueue: true } }
          });
          state.queue.delete(String(id));
          const result: QueueEntry = { ...prepared.data, pid: item.data.pid ?? `pid-${id}` };
          state.submitted.push(result);
          await api.approved({ data: result });
          return result;
        },
        removeFromQueue: async (id: Id) => {
          const item = state.queue.get(String(id));
          if (!item) return null;
          state.queue.delete(String(id));
          state.removed.push(item);
          await api.removed({ data: item });
          return item;
        }
      }
    },
    "./settings": {
      load: async () => ({
        model: "test",
        reviewRemote: state.reviewRemote,
        timeoutMs: 5000,
        maxConcurrency: 4
      })
    },
    "./scope": {
      context: async (uid: Id, data: PostData) => ({
        uid,
        cid: String(data.cid ?? 2),
        content: data.content
      }),
      exempt: async () => state.exempt,
      remote: (uid: Id) => String(uid).startsWith("https://")
    },
    "./classifier": {
      classify: async () => {
        state.calls++;
        if (state.classifyHook) return await state.classifyHook();
        return {
          verdict: state.verdict,
          score: 0.7,
          reasons: ["<img src=x onerror=alert(1)> [[admin:test]]"],
          categories: ["spam"],
          model: "test"
        };
      }
    },
    "./audit": {
      record: async (entry: { queueId?: Id; action: string; verdict?: string; pid?: Id }) =>
        state.audit.push(entry)
    },
    "./locks": {
      withLock: async <T>(
        _key: string,
        fn: (lease: { assertOwned(): Promise<void> }) => Promise<T>
      ) => await fn({ assertOwned: async () => {} })
    }
  };
  const api = createModuleGraph(dependencies)<NewPostApi>("newPost");
  return { api, state, enqueueItem };
}

test("shouldQueue enqueues non-exempt posts without blocking on AI, then NORMAL auto-publishes asynchronously", async () => {
  const { api, state, enqueueItem } = fixture();
  const gate = deferred<{
    verdict: string;
    score: number;
    reasons: string[];
    categories: string[];
    model: string;
  }>();
  state.classifyHook = () => gate.promise;

  const data: PostData = { uid: 7, content: "hello", cid: 2 };
  const result = await api.shouldQueue({ uid: 7, data, shouldQueue: false });
  assert.equal(result.shouldQueue, true);
  assert.equal(state.calls, 0);

  const envelope = await enqueueItem(data);
  assert.equal(envelope.aiReviewPending, "1");
  assert.equal(envelope.aiReviewNativeQueue, undefined);
  assert.equal(state.calls, 0);

  const pendingView = await api.get({
    posts: [{ ...envelope, data: { content: "<p>hello</p>", rawContent: "hello" } }]
  });
  assert.match(pendingView.posts[0].data.content, /AI: PENDING/);
  assert.equal(pendingView.posts[0].data.rawContent, "hello");

  const tickPromise = api.tick();
  gate.resolve({ verdict: "NORMAL", score: 0.1, reasons: [], categories: [], model: "test" });
  await tickPromise;

  assert.equal(state.calls, 1);
  assert.equal(state.queue.size, 0);
  assert.equal(state.submitted.length, 1);
  assert.equal(state.audit.length, 1);
  assert.equal(state.audit[0].action, "allow");
  assert.equal(state.audit[0].queueId, envelope.id);
});

test("NORMAL keeps post queued when native moderation already required a queue", async () => {
  const { api, state, enqueueItem } = fixture();
  state.verdict = "NORMAL";
  const data: PostData = { uid: 7, content: "hello", cid: 2 };
  const result = await api.shouldQueue({ uid: 7, data, shouldQueue: true });
  assert.equal(result.shouldQueue, true);

  const envelope = await enqueueItem(data);
  assert.equal(envelope.aiReviewNativeQueue, "1");
  await api.tick();

  assert.equal(state.submitted.length, 0);
  assert.equal(state.queue.size, 1);
  const stored = state.queue.get(envelope.id!)!;
  assert.equal(JSON.parse(stored.aiReview!).verdict, "NORMAL");
  assert.equal(stored.aiReviewPending, undefined);
  assert.equal(state.audit[0].action, "allow");
  assert.ok(state.cacheDeletes.includes("post-queue"));
});

test("SUSPICIOUS and ERROR remain in native queue and retain durable AI reasons", async () => {
  for (const verdict of ["SUSPICIOUS", "ERROR"]) {
    const { api, state, enqueueItem } = fixture();
    state.verdict = verdict;
    const data: PostData = { uid: 7, content: "hello", cid: 2 };
    const result = await api.shouldQueue({ uid: 7, data, shouldQueue: false });
    assert.equal(result.shouldQueue, true);
    const envelope = await enqueueItem(data);
    await api.tick();

    assert.equal(state.submitted.length, 0);
    assert.equal(state.removed.length, 0);
    const stored = state.queue.get(envelope.id!)!;
    assert.equal(JSON.parse(stored.aiReview!).verdict, verdict);
    assert.equal(stored.aiReviewPending, undefined);
    assert.equal(data.aiReview, undefined);
    assert.equal(state.audit[0].queueId, envelope.id);
    assert.equal(state.audit[0].action, "queue");
  }
});

test("ABNORMAL automatically removes queued post without publishing, including native queued users", async () => {
  const { api, state, enqueueItem } = fixture();
  state.verdict = "ABNORMAL";
  const data: PostData = { uid: 7, content: "bad", cid: 2 };
  const result = await api.shouldQueue({ uid: 7, data, shouldQueue: true });
  assert.equal(result.shouldQueue, true);
  const envelope = await enqueueItem(data);
  await api.tick();

  assert.equal(state.queue.size, 0);
  assert.equal(state.submitted.length, 0);
  assert.equal(state.removed.length, 1);
  assert.equal(state.audit.length, 1);
  assert.equal(state.audit[0].action, "reject");
  assert.equal(state.audit[0].queueId, envelope.id);
});

test("exempt staff do not invoke AI, do not force queue, and do not weaken native queue requirements", async () => {
  const { api, state } = fixture();
  state.exempt = true;
  assert.equal(
    (await api.shouldQueue({ uid: 1, data: { content: "hi", cid: 2 }, shouldQueue: false }))
      .shouldQueue,
    false
  );
  assert.equal(
    (await api.shouldQueue({ uid: 1, data: { content: "hi", cid: 2 }, shouldQueue: true }))
      .shouldQueue,
    true
  );
  assert.equal(state.calls, 0);
});

test("queue presentation escapes provider reasons without altering approval source", async () => {
  const { api, state, enqueueItem } = fixture();
  state.verdict = "SUSPICIOUS";
  const data: PostData = { uid: 7, content: "source", cid: 2 };
  await api.shouldQueue({ uid: 7, data, shouldQueue: false });
  const envelope = await enqueueItem(data);
  await api.tick();

  const stored = state.queue.get(envelope.id!)!;
  const result = await api.get({
    posts: [{ ...stored, data: { content: "<p>source</p>", rawContent: "source" } }]
  });
  assert.match(result.posts[0].data.content, /&lt;img/);
  assert.doesNotMatch(result.posts[0].data.content, /<img|\[\[admin/);
  assert.equal(result.posts[0].data.rawContent, "source");
});

test("remote topics enqueue immediately without calling AI, then auto-approve or stay queued with reserved topic identity preserved", async () => {
  const { api, state } = fixture();
  state.verdict = "NORMAL";
  const data = {
    uid: "https://remote/user",
    tid: "https://remote/topic",
    pid: "https://remote/post",
    cid: 2,
    content: "remote"
  };
  await assert.rejects(api.remoteTopic(data), /ai-review:queued/);
  assert.equal(state.calls, 0);
  assert.equal(state.queue.size, 1);
  const queued = Array.from(state.queue.values())[0];
  assert.equal(queued.data.tid, undefined);
  assert.equal(data.tid, "https://remote/topic");

  await api.tick();
  assert.equal(state.calls, 1);
  assert.equal(state.submitted.length, 1);
  assert.equal(state.submitted[0].data.tid, data.tid);
  await api.remoteTopic(state.submitted[0].data);
  assert.equal(state.calls, 1);
});

test("remote switch exemption and local topic creation bypass remote interception", async () => {
  const { api, state } = fixture();
  state.exempt = true;
  const remote = { uid: "https://remote/user", content: "hello" };
  assert.equal(await api.remoteReply(remote), remote);
  const local = { uid: 7, content: "hello" };
  assert.equal(await api.remoteTopic(local), local);
  assert.equal(state.calls, 0);
});

test("disabled remote review does not need topic metadata to leave federation unchanged", async () => {
  const { api, state } = fixture();
  state.reviewRemote = false;
  const data = { uid: "https://remote/user", tid: "https://remote/topic", content: "remote" };
  assert.equal(await api.remoteReply(data), data);
  assert.equal(state.calls, 0);
  assert.equal(state.queue.size, 0);
});

test("empty composer shouldQueue probes do not enqueue, call AI, or record audit entries", async () => {
  const { api, state } = fixture();
  const topicProbe = await api.shouldQueue({
    uid: 7,
    data: { cid: 2, content: "" },
    shouldQueue: false
  });
  assert.equal(topicProbe.shouldQueue, false);
  const replyProbe = await api.shouldQueue({
    uid: 7,
    data: { tid: 9, content: "   " },
    shouldQueue: true
  });
  assert.equal(replyProbe.shouldQueue, true);
  assert.equal(state.calls, 0);
  assert.equal(state.audit.length, 0);
  const crosspost = await api.shouldQueue({
    uid: 7,
    data: { tid: 9, crosspostCid: 3 },
    shouldQueue: false
  });
  assert.equal(crosspost.shouldQueue, true);
  assert.equal(state.calls, 0);
});

test("manual moderator approval before AI finishes cancels pending review without duplicate action", async () => {
  const { api, state, enqueueItem } = fixture();
  const gate = deferred<{
    verdict: string;
    score: number;
    reasons: string[];
    categories: string[];
    model: string;
  }>();
  state.classifyHook = () => gate.promise;

  const data: PostData = { uid: 7, content: "hello", cid: 2 };
  await api.shouldQueue({ uid: 7, data, shouldQueue: false });
  const envelope = await enqueueItem(data);

  const tickPromise = api.tick();
  // Moderator manually approves while AI call is still in flight.
  const stored = state.queue.get(envelope.id!)!;
  state.queue.delete(envelope.id!);
  await api.approved({ data: stored });

  gate.resolve({
    verdict: "ABNORMAL",
    score: 0.99,
    reasons: ["spam"],
    categories: ["spam"],
    model: "test"
  });
  await tickPromise;

  assert.equal(state.removed.length, 0);
  assert.equal(state.submitted.length, 0);
  assert.equal(state.audit.length, 0);
});
