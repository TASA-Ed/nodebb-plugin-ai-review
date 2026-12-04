import type * as SettingsModule from "../lib/settings.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createModuleGraph } from "./helpers.js";
function fixture() {
  const state: { stored: Record<string, unknown>; writes: number } = { stored: {}, writes: 0 };
  const host = {
    meta: {
      settings: {
        get: async () => ({ ...state.stored }),
        set: async (_name: string, values: Record<string, unknown>) => {
          state.stored = { ...values };
          state.writes++;
        }
      }
    },
    user: { isGlobalModerator: async (uid: number) => uid === 2 }
  };
  const api = createModuleGraph({ "./host": host })<typeof SettingsModule>("settings");
  return { api, state };
}

test("API key is write-only, blank preserves, explicit clear removes", async () => {
  const { api, state } = fixture();
  const result = await api.save({
    endpoint: "https://provider.example/v1/",
    apiKey: "secret",
    reviewerUid: 2
  });
  assert.equal(result.apiKey, undefined);
  assert.equal(result.apiKeyConfigured, true);
  assert.equal(state.stored.endpoint, "https://provider.example/v1");
  await api.save({ apiKey: "" });
  assert.equal((await api.load()).apiKey, "secret");
  assert.equal((await api.admin()).apiKey, undefined);
  await api.save({ clearApiKey: true });
  assert.equal((await api.admin()).apiKeyConfigured, false);
});

test("rejects invalid threshold ordering, unbounded concurrency and secret-bearing URLs", async () => {
  const { api, state } = fixture();
  for (const input of [
    { suspiciousThreshold: 0.9, abnormalThreshold: 0.5 },
    { maxConcurrency: 0 },
    { maxConcurrency: 1.5 },
    { timeoutMs: NaN },
    { endpoint: "javascript:alert(1)" },
    { endpoint: "https://user:key@example.com/v1" },
    { endpoint: "https://example.com/v1?key=secret" },
    { apiKey: {} },
    { exemptGroups: [{}] },
    { reviewerUid: 7 },
    { newPostCids: "typo" },
    { editCids: ["0"] },
    { suspiciousProfileAction: "delete" }
  ])
    await assert.rejects(api.save(input), /ai-review:(invalid-settings|invalid-reviewer)/);
  assert.equal(state.writes, 0);
});

test("category lists and exemptions round-trip through NodeBB string storage", async () => {
  const { api } = fixture();
  await api.save({
    newPostCids: "1,2\n2",
    editCids: ["3"],
    exemptGroups: "trusted\neditors",
    editEnabled: "0",
    profileEnabled: "0",
    suspiciousProfileAction: "rollback",
    reviewRemote: "on"
  });
  const loaded = await api.load();
  assert.deepEqual(Array.from(loaded.newPostCids), ["1", "2"]);
  assert.deepEqual(Array.from(loaded.editCids), ["3"]);
  assert.deepEqual(Array.from(loaded.exemptGroups), ["trusted", "editors"]);
  assert.equal(loaded.editEnabled, false);
  assert.equal(loaded.profileEnabled, false);
  assert.equal(loaded.suspiciousProfileAction, "rollback");
  assert.equal(loaded.reviewRemote, true);
});
