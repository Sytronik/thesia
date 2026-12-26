const { spawnSync } = require("node:child_process");
const { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const target = process.argv[2];
if (!["desktop", "vscode", "baseline"].includes(target)) throw Error("Unknown window suite");
if (process.platform !== "linux" || process.arch !== "x64") {
  throw Error(
    `Real window tests require Linux x64 (WebKitWebDriver and Linux VSIX). Found ${process.platform} ${process.arch}. No run counted.`,
  );
}
if (!process.env.DISPLAY) throw Error("Start the virtual display before running the suites");

const output = resolve("dist/ui", new Date().toISOString().replaceAll(":", "-"));
function run(app, round) {
  const temp = mkdtempSync(join(tmpdir(), "thesia-ui-"));
  const folder = join(temp, "audio");
  const artifacts = join(output, String(round), app);
  mkdirSync(artifacts, { recursive: true });
  try {
    mkdirSync(join(folder, "other"), { recursive: true });
    for (const [sample, file] of [
      ["sample_48k.wav", "mono.wav"],
      ["stereo/sample_48k.wav", "stereo.wav"],
      ["sample_24k.wav", "other/mono.wav"],
      ["invalid_audio.wav", "invalid.wav"],
    ])
      copyFileSync(join("samples", sample), join(folder, file));
    const env = {
      ...process.env,
      HOME: temp,
      THESIA_PROFILE: temp,
      XDG_CONFIG_HOME: join(temp, "config"),
      XDG_DATA_HOME: join(temp, "data"),
      XDG_CACHE_HOME: join(temp, "cache"),
      XDG_STATE_HOME: join(temp, "state"),
      THESIA_AUDIO: folder,
      THESIA_ARTIFACTS: artifacts,
    };
    delete env.EXTENSION_DEV_PATH;
    // Keep all launches in this suite on one bus, isolated from the user's running app.
    const result = spawnSync(
      "dbus-run-session",
      ["--", process.execPath, join(__dirname, app + ".cjs")],
      {
        stdio: "inherit",
        env,
      },
    );
    if (result.error) throw result.error;
    if (result.status !== 0 || !existsSync(join(artifacts, "complete.png"))) {
      throw Error(`${app} failed on round ${round}. See ${artifacts}`);
    }
  } finally {
    for (const path of [
      "editor/chromedriver.log",
      "editor/settings/logs",
      "editor/screenshots",
      "editor/reports",
    ]) {
      const from = join(temp, path);
      if (existsSync(from)) cpSync(from, join(artifacts, path), { recursive: true });
    }
    rmSync(temp, { recursive: true, force: true });
  }
}

if (target === "baseline") {
  for (let round = 1; round <= 3; round++) {
    run("desktop", round);
    run("vscode", round);
    console.log(`Completed both real windows, ${round}/3`);
  }
} else run(target, 1);
