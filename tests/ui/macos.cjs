const { execFileSync } = require("node:child_process");
const { join, resolve } = require("node:path");
const { accessSync, copyFileSync, readFileSync } = require("node:fs");

const profile = process.env.THESIA_PROFILE;
const bundle = resolve(process.env.THESIA_DESKTOP ?? "target/release/bundle/macos/thesia.app");
accessSync(join(bundle, "Contents/MacOS/thesia"));
const options = {
  cwd: profile,
  stdio: "inherit",
  env: { ...process.env, THESIA_DESKTOP: bundle },
};
execFileSync("ruby", [join(__dirname, "macos.rb")], options);
execFileSync(
  "xcodebuild",
  [
    "test",
    "-scheme",
    "ViewerUI",
    "-destination",
    "platform=macOS",
    "-derivedDataPath",
    join(profile, "build"),
    "-resultBundlePath",
    join(process.env.THESIA_ARTIFACTS, "Viewer.xcresult"),
    "-parallel-testing-enabled",
    "NO",
  ],
  options,
);

// XCUITest runs in a sandbox. Export the test attachments outside the runner.
const output = process.env.THESIA_ARTIFACTS;
const files = join(profile, "screenshots");
execFileSync(
  "xcrun",
  [
    "xcresulttool",
    "export",
    "attachments",
    "--path",
    join(output, "Viewer.xcresult"),
    "--output-path",
    files,
  ],
  options,
);
const manifest = JSON.parse(readFileSync(join(files, "manifest.json"), "utf8"));
for (const { attachments } of manifest) {
  for (const { suggestedHumanReadableName: name, exportedFileName } of attachments) {
    const match = /^(loaded|paused|complete)/.exec(name);
    if (match) copyFileSync(join(files, exportedFileName), join(output, match[1] + ".png"));
  }
}
accessSync(join(output, "loaded.png"));
