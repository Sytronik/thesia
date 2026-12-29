const assert = require("node:assert/strict");
const { accessSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { ExTester, VSBrowser, VSCODE_VERSION_MAX } = require("vscode-extension-tester");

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
  if (process.env.RUNNER_ENVIRONMENT === "github-hosted" && process.platform !== "win32") {
    // Hosted runners can blocklist hardware WebGL. Run the real shaders in SwiftShader.
    const { VSCODE_PROFILE } = require("vscode-extension-tester/out/editor/profiles/vscode");
    const launchArgs = VSCODE_PROFILE.launchArgs.bind(VSCODE_PROFILE);
    VSCODE_PROFILE.launchArgs = (version) => [
      ...launchArgs(version),
      "--use-gl=angle",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
    ];
  }
  if (process.platform === "darwin") {
    // ExTester 8.33 launches through a symlink named "code". Electron then
    // uses Code Helper instead of Code Helper (Plugin) and rejects thesia.node.
    // Keep the signed .app path intact for this test process.
    const shortcut = require("vscode-extension-tester/out/util/codeShortcut");
    shortcut.createCodeShortcut = async (_, binPath) => ({ binPath, dispose: async () => {} });
    // ExTester's setup hook calls waitForWorkbench without a configurable timeout.
    const waitForWorkbench = VSBrowser.prototype.waitForWorkbench;
    VSBrowser.prototype.waitForWorkbench = function (timeout = 90000, check) {
      return waitForWorkbench.call(this, timeout, check);
    };
  }
  // ExTester treats backslashes in its glob pattern as escapes on Windows.
  const suite = join(__dirname, "webview.cjs").replaceAll("\\", "/");
  const status = await tester.runTests(suite, {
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
