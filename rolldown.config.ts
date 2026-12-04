import { defineConfig } from "rolldown";

export default defineConfig([
  {
    input: "lib/index.ts",
    platform: "node",
    // Keep provider dependencies external; NodeBB loads this ESM namespace through
    // Node 22.12+'s synchronous require(esm), so do not introduce top-level await.
    external: ["ai", "@ai-sdk/openai-compatible"],
    output: { file: "build/index.js", format: "es", sourcemap: true }
  },
  {
    input: "public/admin.ts",
    platform: "browser",
    // NodeBB links each plugin module individually; emit self-contained files without shared chunks.
    external: ["translator", "modals", "hooks"],
    output: { file: "build/admin.js", format: "es", sourcemap: true }
  },
  {
    input: "public/review.ts",
    platform: "browser",
    external: ["translator", "modals"],
    output: { file: "build/review.js", format: "es", sourcemap: true }
  }
]);
