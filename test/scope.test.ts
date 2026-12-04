import type * as ScopeModule from "../lib/scope.js";
import type * as SettingsModule from "../lib/settings.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createModuleGraph } from "./helpers.js";
type Id = string | number;
function fixture() {
  const host = {
    user: {
      isAdministrator: async (uid: Id) => uid === 1,
      isGlobalModerator: async (uid: Id) => uid === 2,
      getUserFields: async () => ({
        joindate: Date.now() - 5 * 86400000,
        postcount: "12",
        reputation: "8"
      })
    },
    groups: {
      isMemberOfAny: async (uid: Id, groups: string[]) => uid === 9 && groups.includes("trusted")
    },
    categories: { getCategoryField: async (cid: Id) => (cid === "4" ? "Support" : "General") },
    topics: { getTopicFields: async () => ({ cid: "4", title: "Original title", mainPid: 10 }) },
    posts: {
      getPostFields: async () => ({ content: "<p>html</p>", sourceContent: "raw markdown" })
    },
    privileges: {
      categories: {
        isAdminOrMod: async (cid: Id, uid: Id) => uid === 1 || (uid === 8 && String(cid) === "4")
      }
    }
  };
  return createModuleGraph({ "./host": host })<typeof ScopeModule>("scope");
}
const settings = {
  ...createModuleGraph({ "./host": {} })<typeof SettingsModule>("settings").defaults,
  editEnabled: true,
  newPostCids: [],
  editCids: [],
  exemptGroups: ["trusted"],
  reviewRemote: false
};

test("scope separates new posts and edits while retaining staff and group exemptions", async () => {
  const api = fixture();
  assert.equal(await api.exempt(1, "4", settings), true);
  assert.equal(await api.exempt(8, "4", settings), true);
  assert.equal(await api.exempt(8, "5", settings), false);
  assert.equal(await api.exempt(9, "4", settings), true);
  assert.equal(await api.exempt(0, "4", settings), false);
  const limited = { ...settings, newPostCids: ["4"], editCids: ["5"] };
  assert.equal(await api.exempt(7, "4", limited), false);
  assert.equal(await api.exempt(7, "4", limited, "edit"), true);
  assert.equal(await api.exempt(7, "5", { ...settings, editEnabled: false }, "edit"), true);
  assert.equal(await api.exempt("https://remote/user", "4", settings), true);
  assert.equal(
    await api.exempt("https://remote/user", "4", { ...settings, reviewRemote: true }),
    false
  );
});

test("replies resolve category and send source text plus author signals without inherited title", async () => {
  const result = await fixture().context(7, {
    tid: 3,
    content: "<p>parsed</p>",
    sourceContent: "raw"
  });
  assert.equal(result.cid, "4");
  assert.equal(result.title, "");
  assert.equal(result.content, "raw");
  assert.equal(result.category, "Support");
  assert.equal(result.author.accountAgeDays, 5);
  assert.equal(result.author.postcount, 12);
  assert.equal(result.author.reputation, 8);
});

test("crossposts review the original text and title in destination category", async () => {
  const result = await fixture().context(7, { tid: 3, crosspostCid: "5" });
  assert.equal(result.cid, "5");
  assert.equal(result.title, "Original title");
  assert.equal(result.content, "raw markdown");
});

test("profile scope exempts admins, global mods, exempt groups, and respects profileEnabled", async () => {
  const api = fixture();
  assert.equal(await api.exempt(1, undefined, settings, "profile"), true);
  assert.equal(await api.exempt(2, undefined, settings, "profile"), true);
  assert.equal(await api.exempt(8, undefined, settings, "profile"), false);
  assert.equal(await api.exempt(9, undefined, settings, "profile"), true);
  assert.equal(
    await api.exempt(7, undefined, { ...settings, profileEnabled: false }, "profile"),
    true
  );
  const ctx = await api.profileContext(7, "aboutme", "Hello world");
  assert.equal(ctx.kind, "aboutme");
  assert.equal(ctx.content, "Hello world");
  assert.equal(ctx.author.postcount, 12);
});
