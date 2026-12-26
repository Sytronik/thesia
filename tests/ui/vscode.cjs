const assert = require("node:assert/strict");
const { accessSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { ExTester, VSCODE_VERSION_MAX } = require("vscode-extension-tester");

async function test() {
  const { vsixTarget } = await import("../../scripts/vsix-target.mjs");
  const vsixFile = resolve(`dist/thesia-${vsixTarget()}.vsix`);
  accessSync(vsixFile);
  const tester = new ExTester(
    join(process.env.THESIA_PROFILE, "editor"),
    undefined,
    join(process.env.THESIA_PROFILE, "extensions"),
  );
  const vscodeVersion = VSCODE_VERSION_MAX;
  await tester.downloadCode(vscodeVersion);
  await tester.downloadChromeDriver(vscodeVersion);
  await tester.installVsix({ vsixFile });
  if (process.platform === "darwin") {
    // ExTester 8.33 launches through a symlink named "code". Electron then
    // uses Code Helper instead of Code Helper (Plugin) and rejects thesia.node.
    // Keep the signed .app path intact for this test process.
    const shortcut = require("vscode-extension-tester/out/util/codeShortcut");
    shortcut.createCodeShortcut = async (_, binPath) => ({ binPath, dispose: async () => {} });
  }
  const status = await tester.runTests(join(__dirname, "webview.cjs"), {
    vscodeVersion,
    resources: [process.env.THESIA_AUDIO],
    locale: "en",
  });
  assert.equal(status, 0, "ExTester suite failed");
}
test().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
