import { build } from "esbuild";
import { createRequire } from "node:module";
import { resolve } from "node:path";

// Bundle the real entry point with explicit substitutes for native or UI boundaries.
// Keep test access out of production exports and use the project's existing bundler.
export async function loadModule(entry, substitutes, window = {}) {
  const { outputFiles } = await build({
    entryPoints: [entry],
    write: false,
    platform: "node",
    format: "cjs",
    bundle: true,
    jsx: "automatic",
    packages: "external",
    plugins: [
      {
        name: "test-boundaries",
        setup(builder) {
          builder.onResolve({ filter: /.*/ }, ({ path }) => {
            if (Object.hasOwn(substitutes, path)) return { path, external: true };
          });
        },
      },
    ],
  });
  const filename = resolve(entry);
  const require = createRequire(filename);
  const module = { exports: {} };
  const run = new Function("module", "require", "__filename", "window", outputFiles[0].text);
  run(
    module,
    (name) => (Object.hasOwn(substitutes, name) ? substitutes[name] : require(name)),
    filename,
    window,
  );
  return module.exports;
}
