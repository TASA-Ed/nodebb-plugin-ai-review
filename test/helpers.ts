import fs from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { rolldown } from "rolldown";

export const nativeRequire = createRequire(import.meta.url);
export type DependencyLoader = (id: string) => unknown;

const sourceDirectory = new URL("../lib/", import.meta.url);

// TypeScript 7 exposes the native checker, not the old transpileModule API.
// Reuse the production bundler and keep every dependency external for injection.
const compiledSources = new Map(
  await Promise.all(
    fs
      .readdirSync(sourceDirectory)
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts"))
      .map(async (file) => {
        const filename = fileURLToPath(new URL(file, sourceDirectory));
        const bundle = await rolldown({
          input: filename,
          external: () => true,
          logLevel: "silent"
        });
        try {
          const { output } = await bundle.generate({ format: "cjs" });
          const chunk = output.find((item) => item.type === "chunk");
          if (!chunk) throw new Error(`No test module emitted for ${file}`);
          return [filename, { code: chunk.code, exports: chunk.exports }] as const;
        } finally {
          await bundle.close();
        }
      })
  )
);

/** CommonJS exists only in this isolated fixture, never in the plugin runtime. */
export function loadSource<T>(
  name: string,
  dependency: DependencyLoader,
  module: { exports: unknown } = { exports: {} }
): T {
  const filename = fileURLToPath(new URL(`../lib/${name}.ts`, import.meta.url));
  const compiled = compiledSources.get(filename);
  if (compiled === undefined) throw new Error(`Unknown test module: ${name}`);
  // ESM instantiates export names before evaluating circular imports. Provide
  // those slots so CJS namespace interop captures live getters, not an empty map.
  for (const exported of compiled.exports) {
    Object.defineProperty(module.exports, exported, {
      value: undefined,
      writable: true,
      enumerable: true,
      configurable: true
    });
  }
  const execute = vm.runInThisContext(
    `(function (require, module, exports) {${compiled.code}\n})`,
    { filename }
  ) as (require: DependencyLoader, module: { exports: unknown }, exports: unknown) => void;
  execute(
    (id) => dependency(id.startsWith(".") ? id.replace(/\.js$/, "") : id),
    module,
    module.exports
  );
  return module.exports as T;
}

/** Create a cached module graph loader over `lib/` with selective dependency overrides. */
export function createModuleGraph(overrides: Record<string, unknown>) {
  const cache = new Map<string, { exports: unknown }>();
  function load<T>(name: string): T {
    const existing = cache.get(name);
    if (existing) return existing.exports as T;
    const mod: { exports: unknown } = { exports: {} };
    cache.set(name, mod);
    return loadSource<T>(
      name,
      (id) => {
        if (Object.hasOwn(overrides, id)) return overrides[id];
        if (id.startsWith("./")) return load(id.slice(2));
        return nativeRequire(id);
      },
      mod
    );
  }
  return load;
}

export function deferred<T = void>() {
  return Promise.withResolvers<T>();
}
