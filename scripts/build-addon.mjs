import { spawnSync } from "node:child_process";
import { copyFileSync, globSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const linuxX64 = process.platform === "linux" && process.arch === "x64";
const bundleOpenBlas = linuxX64 || process.platform === "win32";
const target = join(root, "target", "vscode");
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
    ...(linuxX64 ? ["--features", "linux-static-blas"] : []),
    ...(bundleOpenBlas ? ["--message-format=json-render-diagnostics"] : []),
  ],
  {
    cwd: root,
    stdio: bundleOpenBlas ? ["inherit", "pipe", "inherit"] : "inherit",
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    env: linuxX64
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

if (bundleOpenBlas) {
  // Cargo's build directory layout varies across toolchains. Use the active
  // build script's output so a cached OpenBLAS from an older build cannot win.
  const build = result.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .find(
      (message) =>
        message.reason === "build-script-executed" && message.package_id.includes("#openblas-src@"),
    );
  if (!build) throw new Error("Cargo did not report the OpenBLAS build directory.");
  const destinationLicense = join(destination, "LICENSE-OpenBLAS.txt");
  if (linuxX64) {
    const [license] = globSync("OpenBLAS-*/LICENSE", { cwd: build.out_dir });
    if (!license) throw new Error(`The OpenBLAS source license is missing from ${build.out_dir}.`);
    copyFileSync(join(build.out_dir, license), destinationLicense);
  } else {
    // Use the same vcpkg triplet that openblas-src actually linked.
    const lib = build.linked_paths.find((path) => path.startsWith("native="));
    if (!lib) throw new Error("Cargo did not report the vcpkg OpenBLAS library directory.");
    copyFileSync(
      join(lib.slice("native=".length), "..", "share", "openblas", "copyright"),
      destinationLicense,
    );
  }
}
