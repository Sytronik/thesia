import { spawnSync } from "node:child_process";
import { copyFileSync, globSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const staticBlas = process.argv.includes("--linux-static-blas");
if (staticBlas && (process.platform !== "linux" || process.arch !== "x64")) {
  throw new Error("Build the Linux x64 VSIX on a Linux x64 build host.");
}
const target = join(root, "target", staticBlas ? "vscode-linux-x64" : "vscode");
const result = spawnSync(
  "cargo",
  [
    "build",
    "--locked",
    "--release",
    "-p",
    "thesia-napi",
    "--target-dir",
    target,
    ...(staticBlas ? ["--features", "linux-static-blas"] : []),
  ],
  {
    cwd: root,
    stdio: "inherit",
    env: staticBlas
      ? {
          ...process.env,
          OPENBLAS_TARGET: "CORE2",
          OPENBLAS_DYNAMIC_ARCH: "1",
          OPENBLAS_USE_LOCKING: "1",
          OPENBLAS_NUM_THREADS: "1",
          NO_LAPACK: "1",
        }
      : process.env,
  },
);
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);

const library = {
  darwin: "libthesia_napi.dylib",
  linux: "libthesia_napi.so",
  win32: "thesia_napi.dll",
}[process.platform];
if (!library) throw new Error(`Unsupported addon platform: ${process.platform}`);
const destination = join(root, "apps", "vscode", "dist");
mkdirSync(destination, { recursive: true });
// Replace the inode so macOS does not reuse the previous binary's code-signing state.
const staging = mkdtempSync(join(destination, ".addon-"));
try {
  const addon = join(staging, "thesia.node");
  copyFileSync(join(target, "release", library), addon);
  renameSync(addon, join(destination, "thesia.node"));
} finally {
  rmSync(staging, { recursive: true, force: true });
}

if (staticBlas) {
  const [license] = globSync("release/build/openblas-src-*/out/OpenBLAS-*/LICENSE", {
    cwd: target,
  });
  if (!license) throw new Error("The OpenBLAS source license is missing from the build.");
  copyFileSync(join(target, license), join(destination, "LICENSE-OpenBLAS.txt"));
}
