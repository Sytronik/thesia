const assert = require("node:assert/strict");
const { accessSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { ExTester, VSCODE_VERSION_MAX } = require("vscode-extension-tester");

async function test() {
  const vsixFile = resolve("dist/thesia-linux-x64.vsix");
  accessSync(vsixFile);
  const tester = new ExTester(
    join(process.env.HOME, "editor"),
    undefined,
    join(process.env.HOME, "extensions"),
  );
  const vscodeVersion = VSCODE_VERSION_MAX;
  await tester.downloadCode(vscodeVersion);
  await tester.downloadChromeDriver(vscodeVersion);
  await tester.installVsix({ vsixFile });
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
