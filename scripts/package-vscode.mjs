import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const extension = join(root, "apps", "vscode");
const output = join(root, "dist", "thesia-linux-x64.vsix");

function run(program, args, cwd = root) {
  const result = spawnSync(program, args, { cwd, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${program} exited with status ${result.status}`);
}

run(process.execPath, ["scripts/build-addon.mjs", "--linux-static-blas"]);
run("npm", ["run", "build:wasm"]);
run("npm", ["run", "build:webview"]);
run("npm", ["run", "build:extension"]);
mkdirSync(join(root, "dist"), { recursive: true });

const staging = mkdtempSync(join(tmpdir(), "thesia-vsix-"));
try {
  for (const file of ["package.json", "README.md"]) {
    copyFileSync(join(extension, file), join(staging, file));
  }
  copyFileSync(join(root, "LICENSE"), join(staging, "LICENSE"));
  cpSync(join(extension, "dist"), join(staging, "dist"), { recursive: true });
  run(
    process.execPath,
    [
      join(root, "node_modules", "@vscode", "vsce", "vsce"),
      "package",
      "--target",
      "linux-x64",
      "--no-dependencies",
      "--out",
      output,
    ],
    staging,
  );
} finally {
  rmSync(staging, { recursive: true, force: true });
}
