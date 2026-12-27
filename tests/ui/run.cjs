const { spawnSync } = require("node:child_process");
const {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
} = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const target = process.argv[2];
if (!["desktop", "vscode", "pair", "baseline"].includes(target))
  throw Error("Unknown window suite");
const linux = process.platform === "linux";
if (linux && !process.env.DISPLAY)
  throw Error("Start the virtual display before running the suites");
const output = resolve("dist/ui", new Date().toISOString().replaceAll(":", "-"));
// Reuse only archives, never an installed extension or user settings.
const cache = process.env.THESIA_UI_CACHE;
function copyArchives(from, to) {
  if (!from || !to || !existsSync(from)) return;
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    if (/\.(zip|tar\.gz)$/.test(name) && !existsSync(join(to, name))) {
      copyFileSync(join(from, name), join(to, name));
    }
  }
}
function run(app, round) {
  // VS Code IPC sockets have a 103-byte path limit on macOS.
  const temp = mkdtempSync(join(process.platform === "darwin" ? "/tmp" : tmpdir(), "thesia-ui-"));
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
      ...(linux ? { HOME: temp } : {}),
      THESIA_PROFILE: temp,
      XDG_CONFIG_HOME: join(temp, "config"),
      XDG_DATA_HOME: join(temp, "data"),
      XDG_CACHE_HOME: join(temp, "cache"),
      XDG_STATE_HOME: join(temp, "state"),
      THESIA_AUDIO: folder,
      THESIA_ARTIFACTS: artifacts,
    };
    delete env.EXTENSION_DEV_PATH;
    const script = app === "desktop" && process.platform === "darwin" ? "macos" : app;
    const command = [process.execPath, join(__dirname, script + ".cjs")];
    if (linux) command.unshift("dbus-run-session", "--");
    if (app === "vscode") copyArchives(cache, join(temp, "editor"));
    const result = spawnSync(command[0], command.slice(1), {
      stdio: "inherit",
      env,
    });
    if (app === "vscode") copyArchives(join(temp, "editor"), cache);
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
    rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
}

const apps = target === "baseline" || target === "pair" ? ["desktop", "vscode"] : [target];
const rounds = target === "baseline" ? 3 : Number(process.argv[3] ?? 1);
if (!Number.isSafeInteger(rounds) || rounds < 1) throw Error("Expected a positive round count");
for (let round = 1; round <= rounds; round++) {
  for (const app of apps) run(app, round);
  console.log(`Completed ${apps.join(" and ")}, ${round}/${rounds}`);
}
