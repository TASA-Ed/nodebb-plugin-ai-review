import { test } from "node:test";
import assert from "node:assert/strict";
import { createModuleGraph, loadSource } from "./helpers.js";

type Id = number | string;
interface Request {
  uid?: Id;
  query?: Record<string, string>;
}
interface Socket {
  uid?: Id;
  join?(room: string): Promise<void> | void;
  leave?(room: string): Promise<void> | void;
}
interface PageItem {
  itemType?: string;
  field?: string;
  pid?: Id;
  uid?: Id;
  cid?: Id;
  username?: string;
  userslug?: string;
  revision?: string;
  content?: string;
  reasons?: string[];
  apiKey?: string;
  ts: number;
}
interface PageBody {
  settings: Record<string, unknown>;
  historyEnabled: boolean;
  stats: { errorRate: string };
  audit: { items: PageItem[]; next: string };
  items: PageItem[];
  activeType?: string;
  filters?: { type: string; active: boolean; url: string }[];
  error: string;
  success: boolean;
}
interface Response {
  statusCode: number;
  body: PageBody;
  template?: string;
  status(code: number): Response;
  json(data: PageBody): Response;
  render(template: string, data: PageBody): void;
}
type Handler = (req: Request, res: Response, next: () => void) => unknown;
interface Route {
  method: string;
  route: string;
  guards: Handler[];
  handler: Handler;
}
interface Navigation {
  req: { uid: Id };
  templateData: { navigation: { route: string }[] };
}
interface AdminApi {
  init(input: { middleware: Record<string, Handler>; router: Record<string, unknown> }): void;
  save(socket: Socket, data: unknown): Promise<{ settings: Record<string, unknown> }>;
  followAudit(socket: Socket, data: unknown): Promise<{ following: boolean }>;
  act(socket: Socket, data: unknown): Promise<{ success: boolean }>;
  renderReview(req: Request, res: Response): Promise<unknown>;
  renderEdits(req: Request, res: Response): Promise<unknown>;
  addModerationNavigation(data: Navigation): Promise<unknown>;
}
interface FixtureState {
  admin: boolean;
  globalMod: boolean;
  cids: number[];
  allowed: number[];
  settings: Record<string, unknown>;
  items: PageItem[];
  audit: PageItem[];
  calls: unknown[][];
  routes: Route[];
  history: number;
  saveError?: Error;
  actError?: Error;
  saved: Record<string, unknown>;
  listCall: { uid: Id; options: { page: number; type?: string } };
}
function fixture() {
  const state: FixtureState = {
    admin: false,
    globalMod: false,
    cids: [],
    allowed: [2],
    settings: {
      endpoint: "https://example.test/v1",
      model: "model",
      apiKeyConfigured: true,
      apiKey: "never-return-this-secret",
      exemptGroups: [],
      newPostCids: [],
      editCids: []
    },
    items: [],
    audit: [],
    calls: [],
    routes: [],
    history: 0,
    saved: {},
    listCall: { uid: 0, options: { page: 0 } }
  };
  const middleware = Object.fromEntries(
    ["ensureLoggedIn"].map((name) => [
      name,
      function (_req: Request, _res: Response, next: () => void) {
        next();
      }
    ])
  );
  const socketAdmin = {
    plugins: {} as {
      saveAiReview?: AdminApi["save"];
      aiReviewFollowAudit?: AdminApi["followAudit"];
    }
  };
  const socketPlugins: Record<string, { act: AdminApi["act"] }> = {};
  const routeHelpers = {
    tryRoute: (fn: Handler) => fn,
    setupAdminPageRoute: (_router: unknown, route: string, guards: Handler[], handler: Handler) =>
      state.routes.push({ method: "get", route, guards, handler }),
    setupPageRoute: (_router: unknown, route: string, guards: Handler[], handler: Handler) =>
      state.routes.push({ method: "get", route, guards, handler })
  };
  const dependencies: Record<string, unknown> = {
    "./host": {
      meta: {
        config: {
          get enablePostHistory() {
            return state.history;
          }
        }
      },
      user: {
        isAdministrator: async () => state.admin,
        isGlobalModerator: async () => state.globalMod,
        getModeratedCids: async () => state.cids
      },
      privileges: {
        categories: {
          isAdminOrMod: async (cid: number) =>
            state.admin || state.globalMod || state.allowed.includes(cid)
        }
      },
      routeHelpers,
      nconf: { get: () => "/forum" },
      socketAdmin,
      socketPlugins
    },
    "./settings": {
      admin: async () => state.settings,
      save: async (input: Record<string, unknown>) => {
        if (state.saveError) throw state.saveError;
        state.saved = input;
      }
    },
    "./classifier": { stats: async () => ({ total: 20, errors: 2, errorRate: 0.1 }) },
    "./pending": {
      list: async (uid: Id, options: { page: number; type?: string }) => {
        state.listCall = { uid, options };
        return { items: state.items, page: 1, pageCount: 1 };
      },
      act: async (...args: unknown[]) => {
        state.calls.push(args);
        if (state.actError) throw state.actError;
      },
      actUnified: async (...args: unknown[]) => {
        state.calls.push(args);
        if (state.actError) throw state.actError;
      }
    },
    "./audit": {
      AUDIT_FOLLOW_ROOM: "admin_ai_review_audit",
      list: async () => ({ items: state.audit, page: 1, pageCount: 2 })
    }
  };
  const load = createModuleGraph(dependencies);
  const api = load<AdminApi>("admin");
  api.init({ middleware, router: {} });
  return { api, state, socketAdmin, socketPlugins };
}

function response(): Response {
  return {
    statusCode: 200,
    body: {} as PageBody,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.body = data;
      return this;
    },
    render(template, data) {
      this.template = template;
      this.body = data;
    }
  };
}

async function runRoute(route: Route | undefined, req: Request, res: Response) {
  assert.ok(route);
  for (const guard of route.guards) {
    let continued = false;
    await guard(req, res, () => {
      continued = true;
    });
    if (!continued) return;
  }
  await route.handler(req, res, () => {});
}

test("settings and audit routes deny guests and non-administrators", async () => {
  const { state } = fixture();
  for (const uid of [0, 7]) {
    const res = response();
    await runRoute(
      state.routes.find((route) => route.route === "/admin/plugins/ai-review"),
      { uid, query: {} },
      res
    );
    assert.equal(res.statusCode, 403);
    assert.equal(res.template, undefined);
  }
});

test("direct socket mutations reject guests and ordinary users before reaching storage", async () => {
  const { api, state } = fixture();
  for (const uid of [undefined, 0, "0", -1, 7]) {
    await assert.rejects(api.save({ uid }, { uid: 1, apiKey: "secret" }), {
      message: "[[ai-review:not-allowed]]"
    });
    await assert.rejects(
      api.act({ uid }, { uid: 1, pid: "17", action: "approve", revision: "latest" }),
      { message: "[[ai-review:not-allowed]]" }
    );
  }
  state.admin = true;
  state.globalMod = true;
  state.cids = [2];
  for (const uid of [undefined, 0, "0", -1]) {
    await assert.rejects(api.save({ uid }, {}), { message: "[[ai-review:not-allowed]]" });
    await assert.rejects(api.act({ uid }, { pid: "17", action: "approve", revision: "latest" }), {
      message: "[[ai-review:not-allowed]]"
    });
  }
  assert.deepEqual(state.saved, {});
  assert.deepEqual(state.calls, []);
});

test("settings mutations are restricted to administrators, not moderator roles", async () => {
  const { api, state } = fixture();
  state.cids = [2];
  await assert.rejects(api.save({ uid: 5 }, { model: "changed" }), {
    message: "[[ai-review:not-allowed]]"
  });
  state.cids = [];
  state.globalMod = true;
  await assert.rejects(api.save({ uid: 7 }, { model: "changed" }), {
    message: "[[ai-review:not-allowed]]"
  });
  assert.deepEqual(state.saved, {});
});

test("ACP strips API keys, presents history warning and recent error rate", async () => {
  const { state } = fixture();
  state.admin = true;
  state.audit = [
    { pid: 1, reasons: ["<script>alert(1)</script>"], apiKey: "audit-secret", ts: 1000 }
  ];
  const res = response();
  await runRoute(
    state.routes.find((route) => route.route === "/admin/plugins/ai-review"),
    { uid: 1, query: {} },
    res
  );
  assert.equal(res.template, "admin/plugins/ai-review");
  assert.equal(res.body.settings.apiKey, undefined);
  assert.equal(res.body.historyEnabled, false);
  assert.equal(res.body.stats.errorRate, "10.0%");
  assert.equal(res.body.audit.items[0].apiKey, undefined);
  assert.equal(res.body.audit.next, "/admin/plugins/ai-review?page=2");
  assert.equal(JSON.stringify(res.body).includes("secret"), false);
});

test("pending routes reject regular users and scope category moderator data", async () => {
  const { state } = fixture();
  const route = state.routes.find((entry) => entry.route === "/ai-review");
  const legacyRoute = state.routes.find((entry) => entry.route === "/ai-review/edits");
  assert.ok(route);
  assert.ok(legacyRoute);
  const denied = response();
  await runRoute(route, { uid: 5, query: {} }, denied);
  assert.equal(denied.statusCode, 403);
  state.cids = [2];
  state.items = [
    {
      itemType: "edit",
      pid: 1,
      cid: 2,
      revision: "r1",
      content: "<img src=x onerror=alert(1)>",
      reasons: ["Reason"],
      ts: 1000
    },
    { itemType: "edit", pid: 2, cid: 3, content: "private category text", ts: 1000 },
    { itemType: "aboutme", uid: 9, content: "profile text", ts: 1000 }
  ];
  const res = response();
  await runRoute(route, { uid: 5, query: { page: "-2", type: "aboutme" } }, res);
  assert.equal(res.template, "ai-review/review");
  assert.equal(res.body.items.length, 1);
  assert.equal(res.body.items[0].pid, 1);
  assert.equal(state.listCall.uid, 5);
  assert.equal(state.listCall.options.page, 1);
  assert.equal(state.listCall.options.type, "edit");
  assert.equal(JSON.stringify(res.body).includes("private category text"), false);
  assert.equal(JSON.stringify(res.body).includes("profile text"), false);
  assert.equal(res.body.settings, undefined);
});

test("registered settings socket saves settings without echoing secrets", async () => {
  const { state, socketAdmin } = fixture();
  state.admin = true;
  assert.ok(socketAdmin.plugins.saveAiReview);
  const result = await socketAdmin.plugins.saveAiReview(
    { uid: 1 },
    { apiKey: "replacement-secret", editEnabled: true, scoreCorrection: false }
  );
  assert.equal(result.settings.apiKey, undefined);
  assert.equal(result.settings.apiKeyConfigured, true);
  assert.equal(JSON.stringify(result).includes("secret"), false);
  assert.deepEqual(state.saved, {
    apiKey: "replacement-secret",
    editEnabled: true,
    scoreCorrection: false
  });
});

test("settings socket rejects null and non-object payloads before saving", async () => {
  const { api, state } = fixture();
  state.admin = true;
  for (const data of [undefined, null, [], "settings", 17, false]) {
    await assert.rejects(api.save({ uid: 1 }, data), { message: "[[ai-review:invalid-settings]]" });
  }
  assert.deepEqual(state.saved, {});
});

test("moderation socket rejects malformed payloads before acting", async () => {
  const { api, state } = fixture();
  state.cids = [2];
  const valid = { pid: "17", action: "approve", revision: "latest" };
  const invalid = [
    undefined,
    null,
    [],
    "action",
    17,
    false,
    {},
    ...[undefined, null, "", 0, -1, 1.5, {}, [], true, "0", "-1", "1.5"].map((pid) => ({
      ...valid,
      pid
    })),
    ...[undefined, null, "", "purge", 1, {}].map((action) => ({ ...valid, action })),
    ...[undefined, null, "", 1, {}, "x".repeat(257)].map((revision) => ({ ...valid, revision }))
  ];
  for (const data of invalid) {
    await assert.rejects(api.act({ uid: 5 }, data), { message: "[[ai-review:invalid-action]]" });
  }
  assert.deepEqual(state.calls, []);
  assert.equal((await api.act({ uid: 5 }, { ...valid, pid: 17 })).success, true);
  assert.deepEqual(state.calls[0], ["17", "approve", 5, "latest"]);
});

test("provider and storage exception details are not exposed by settings save", async () => {
  const { api, state } = fixture();
  state.admin = true;
  state.saveError = new Error("endpoint failed with api key secret-value");
  await assert.rejects(api.save({ uid: 1 }, {}), { message: "[[ai-review:save-error]]" });
  for (const key of ["invalid-settings", "invalid-reviewer"]) {
    state.saveError = new Error(`[[ai-review:${key}]]`);
    await assert.rejects(api.save({ uid: 1 }, {}), { message: `[[ai-review:${key}]]` });
  }
});

test("registered moderation socket accepts moderators and never trusts a payload actor", async () => {
  const { state, socketPlugins } = fixture();
  for (const role of ["category", "global", "administrator"]) {
    state.cids = role === "category" ? [2] : [];
    state.globalMod = role === "global";
    state.admin = role === "administrator";
    const result = await socketPlugins.aiReview.act(
      { uid: 5 },
      { pid: "17", action: "rollback", revision: "opaque-snapshot", uid: 1, actorUid: 1 }
    );
    assert.deepEqual(state.calls.at(-1), ["17", "rollback", 5, "opaque-snapshot"]);
    assert.equal(result.success, true);
  }
  assert.equal(state.calls.length, 3);
});

test("stale revisions require reload and unknown action failures are sanitized", async () => {
  const { api, state } = fixture();
  state.cids = [2];
  const data = { pid: "17", action: "delete", revision: "old" };
  state.actError = new Error("[[ai-review:stale-edit]]");
  await assert.rejects(api.act({ uid: 5 }, data), { message: "[[ai-review:stale-revision]]" });
  state.actError = new Error("private provider response secret-value");
  await assert.rejects(api.act({ uid: 5 }, data), { message: "[[ai-review:action-error]]" });
  await assert.rejects(api.act({ uid: 5 }, { ...data, action: "purge" }), {
    message: "[[ai-review:invalid-action]]"
  });
  assert.equal(state.calls.length, 2);
});

test("moderation navigation is visible only to moderator roles and is not duplicated", async () => {
  const { api, state } = fixture();
  const data: Navigation = { req: { uid: 5 }, templateData: { navigation: [] } };
  await api.addModerationNavigation(data);
  assert.equal(data.templateData.navigation.length, 0);
  state.cids = [2];
  await api.addModerationNavigation(data);
  await api.addModerationNavigation(data);
  assert.equal(data.templateData.navigation.length, 1);
  assert.equal(data.templateData.navigation[0].route, "/forum/ai-review");
});

test("remote moderation preserves HTTP URI identifiers and rejects unsafe schemes", async () => {
  const { api, state } = fixture();
  state.cids = [2];
  for (const pid of [
    "https://remote.example/posts/17",
    "http://remote.example/posts/17?revision=2#content"
  ]) {
    const result = await api.act(
      { uid: 5 },
      { pid, action: "approve", revision: "remote-revision" }
    );
    assert.equal(result.success, true);
    assert.equal(state.calls.at(-1)?.[0], pid);
  }
  for (const pid of [
    "javascript:alert(1)",
    "file:///private",
    "https://name:secret@example.test/post",
    "https://",
    "//remote.example/post",
    `https://remote.example/${"p".repeat(2048)}`
  ]) {
    await assert.rejects(
      api.act({ uid: 5 }, { pid, action: "approve", revision: "remote-revision" }),
      { message: "[[ai-review:invalid-action]]" }
    );
  }
  assert.equal(state.calls.length, 2);
});

test("global moderators can see pending edits and profile reviews with type filters", async () => {
  const { api, state } = fixture();
  state.globalMod = true;
  state.allowed = [];
  state.items = [
    { itemType: "edit", pid: 1, cid: 9, revision: "latest", ts: 1000 },
    {
      itemType: "aboutme",
      uid: 8,
      username: "alice",
      userslug: "alice",
      revision: "rev-a",
      ts: 2000
    },
    { itemType: "signature", uid: 9, username: "bob", userslug: "bob", revision: "rev-s", ts: 3000 }
  ];
  const res = response();
  await api.renderReview({ uid: 7, query: { type: "signature" } }, res);
  assert.equal(res.body.items.length, 3);
  assert.equal(res.body.activeType, "signature");
  assert.equal(state.listCall.options.type, "signature");
  assert.deepEqual(
    res.body.filters?.map((f) => f.type),
    ["all", "edit", "aboutme", "signature"]
  );
});

test("moderation socket routes profile actions to actUnified and validates action per type", async () => {
  const { api, state } = fixture();
  state.globalMod = true;
  await assert.rejects(
    api.act({ uid: 7 }, { type: "aboutme", targetId: "9", action: "delete", revision: "rev" }),
    { message: "[[ai-review:invalid-action]]" }
  );
  await assert.rejects(
    api.act({ uid: 7 }, { type: "edit", targetId: "17", action: "clear", revision: "rev" }),
    { message: "[[ai-review:invalid-action]]" }
  );
  await assert.rejects(
    api.act({ uid: 7 }, { type: "unknown", targetId: "9", action: "approve", revision: "rev" }),
    { message: "[[ai-review:invalid-action]]" }
  );
  const result = await api.act(
    { uid: 7 },
    { type: "signature", targetId: "9", action: "clear", revision: "rev-s" }
  );
  assert.equal(result.success, true);
  assert.deepEqual(state.calls.at(-1), ["signature", "9", "clear", 7, "rev-s"]);
});

test("history and reviewer failures are actionable without exposing exception details", async () => {
  const { api, state } = fixture();
  state.cids = [2];
  const data = { pid: "17", action: "rollback", revision: "latest" };
  for (const [source, target] of [
    ["history-unavailable", "history-required"],
    ["reviewer-unavailable", "reviewer-unavailable"],
    ["no-privileges", "not-allowed"],
    ["no-pending", "not-found"]
  ]) {
    state.actError = new Error(`[[ai-review:${source}]]`);
    await assert.rejects(api.act({ uid: 5 }, data), { message: `[[ai-review:${target}]]` });
  }
});

test("audit follow socket restricts access to administrators and toggles room membership", async () => {
  const { state, socketAdmin } = fixture();
  const rooms = new Set<string>();
  const makeSocket = (uid: Id | undefined): Socket => ({
    uid,
    join: (room) => {
      rooms.add(room);
    },
    leave: (room) => {
      rooms.delete(room);
    }
  });
  assert.ok(socketAdmin.plugins.aiReviewFollowAudit);
  for (const uid of [undefined, 0, 7]) {
    await assert.rejects(
      socketAdmin.plugins.aiReviewFollowAudit(makeSocket(uid), { follow: true }),
      {
        message: "[[ai-review:not-allowed]]"
      }
    );
  }
  assert.equal(rooms.size, 0);
  state.admin = true;
  assert.deepEqual(await socketAdmin.plugins.aiReviewFollowAudit(makeSocket(1), { follow: true }), {
    following: true
  });
  assert.ok(rooms.has("admin_ai_review_audit"));
  assert.deepEqual(
    await socketAdmin.plugins.aiReviewFollowAudit(makeSocket(1), { follow: false }),
    { following: false }
  );
  assert.equal(rooms.size, 0);
});

test("audit.record emits newly recorded audit entries to the follow room", async () => {
  const emitted: { room: string; event: string; data: Record<string, unknown> }[] = [];
  const auditApi = loadSource<{
    AUDIT_FOLLOW_ROOM: string;
    record(fields: Record<string, unknown>): Promise<string>;
  }>("audit", (id) => {
    if (id === "node:crypto") return { randomUUID: () => "audit-uuid-1" };
    if (id === "./host") {
      return {
        db: {
          setObject: async () => {},
          sortedSetAdd: async () => {}
        },
        socketIO: {
          in: (room: string) => ({
            emit: (event: string, data: Record<string, unknown>) => {
              emitted.push({ room, event, data });
            }
          })
        }
      };
    }
    return undefined;
  });
  const id = await auditApi.record({
    pid: 99,
    kind: "edit",
    verdict: "SUSPICIOUS",
    score: 0.72,
    reasons: ["Spam link"],
    model: "test-model",
    action: "pending"
  });
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].room, auditApi.AUDIT_FOLLOW_ROOM);
  assert.equal(emitted[0].event, "event:ai-review.audit");
  assert.equal(emitted[0].data.id, id);
  assert.equal(emitted[0].data.pid, "99");
  assert.equal(emitted[0].data.score, 0.72);
  assert.deepEqual(emitted[0].data.reasons, ["Spam link"]);
});
