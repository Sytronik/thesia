const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const {
  accessSync,
  copyFileSync,
  existsSync,
  openSync,
  closeSync,
  readFileSync,
} = require("node:fs");
const { join, resolve } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { Builder, By, until, Capabilities } = require("selenium-webdriver");
const {
  mono48,
  stereo48,
  mono24,
  checkWindow,
  save,
  waitForTracks,
  exercise,
  checkSettings,
  removeSelection,
} = require("./viewer.cjs");

const audio = process.env.THESIA_AUDIO;
const profile = process.env.THESIA_PROFILE;
const windows = process.platform === "win32";
const binary =
  process.env.THESIA_DESKTOP ??
  resolve(windows ? "target/release/thesia.exe" : "target/release/thesia");
const endpoint = "http://127.0.0.1:4444";
const mono = join(audio, "mono.wav");
const stereo = join(audio, "stereo.wav");
const open = (...paths) => execFileSync(binary, paths, { timeout: 15000 });

async function launch() {
  const capabilities = new Capabilities().setBrowserName("wry");
  capabilities.set("tauri:options", { application: binary, args: windows ? [] : [mono] });
  return new Builder().usingServer(endpoint).withCapabilities(capabilities).build();
}

async function waitForInitialTrack(driver) {
  // EdgeDriver turns positional arguments into --switches. Forward the file
  // through the installed app's single-instance handler once the window is ready.
  if (windows) {
    await driver.wait(until.elementLocated(By.css('button[aria-label="Play"]')), 30000);
    open(mono);
  }
  await waitForTracks(driver, [mono48]);
}

async function test() {
  accessSync(binary);
  const settings = join(profile, "settings.json");
  assert.ok(!existsSync(settings), "Expected a fresh desktop profile for this round");
  const fd = openSync(join(process.env.THESIA_ARTIFACTS, "tauri-driver.log"), "w");
  // EdgeDriver manages the WebView2 directory containing DevToolsActivePort.
  // THESIA_PROFILE keeps the app settings shared across the two launches.
  const server = spawn("tauri-driver", [], {
    stdio: ["ignore", fd, fd],
    detached: !windows,
  });
  closeSync(fd);
  let failure;
  server.on("error", (error) => {
    failure = error;
  });
  try {
    for (let retries = 0; ; retries++) {
      if (failure) throw failure;
      if (server.exitCode !== null || retries === 100) throw Error("tauri-driver did not start");
      if (
        await fetch(endpoint + "/status")
          .then((r) => r.ok)
          .catch(() => false)
      )
        break;
      await delay(100);
    }
    await checkWindow(
      await launch(),
      async (driver) => {
        await waitForInitialTrack(driver);
        const initial = JSON.parse(readFileSync(settings, "utf8"));
        assert.equal(initial.dBRange, 100);
        assert.equal(initial.specSetting.tOverlap, 4);
        assert.equal(initial.commonNormalize.type, "Off");
        assert.equal(initial.commonGuardClipping, "ReduceGlobalLevel");
        open(stereo);
        await waitForTracks(driver, [mono48, stereo48]);
        await exercise(driver, undefined, process.env.THESIA_NO_AUDIO_DEVICE !== "1");
        copyFileSync(join(audio, "invalid.wav"), mono);
        open(mono);
        const alert = await driver.wait(until.elementLocated(By.css("[role=alert]")), 30000);
        await save(driver, "reload-failed");
        copyFileSync(stereo, mono);
        await driver.findElement(By.xpath("//button[.='Reload']")).click();
        // Successful reload clears the error and replaces mono with two channels.
        await driver.wait(until.stalenessOf(alert), 30000);
        await driver.wait(
          async () => (await driver.findElements(By.css("canvas[class*='ampAxis']"))).length === 4,
          30000,
        );
        copyFileSync("samples/sample_48k.wav", mono);
        open(mono, join(audio, "other/mono.wav"));
        await waitForTracks(driver, [stereo48, mono48, mono24]);
        await save(driver, "duplicates");
        await removeSelection(driver);
        await save(driver, "removed");
      },
      true,
    );
    await checkWindow(
      await launch(),
      async (driver) => {
        await waitForInitialTrack(driver);
        await checkSettings(driver);
        await save(driver, "complete");
      },
      true,
    );
  } finally {
    // Stop the native driver too, including after session startup failures.
    if (server.pid && server.exitCode === null) {
      if (windows) execFileSync("taskkill", ["/PID", String(server.pid), "/T", "/F"]);
      else process.kill(-server.pid, "SIGTERM");
    }
  }
}
test().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
