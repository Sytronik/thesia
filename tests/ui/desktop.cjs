const { spawn, execFileSync } = require("node:child_process");
const { accessSync, copyFileSync, openSync, closeSync } = require("node:fs");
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
const binary = resolve("target/release/thesia");
const endpoint = "http://127.0.0.1:4444";
const mono = join(audio, "mono.wav");
const stereo = join(audio, "stereo.wav");

async function launch() {
  const capabilities = new Capabilities().setBrowserName("wry");
  capabilities.set("tauri:options", { application: binary, args: [mono] });
  return new Builder().usingServer(endpoint).withCapabilities(capabilities).build();
}

async function test() {
  accessSync(binary);
  const fd = openSync(join(process.env.THESIA_ARTIFACTS, "tauri-driver.log"), "w");
  const server = spawn("tauri-driver", [], { stdio: ["ignore", fd, fd], detached: true });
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
    const open = (...paths) => execFileSync(binary, paths, { timeout: 15000 });
    await checkWindow(
      await launch(),
      async (driver) => {
        await waitForTracks(driver, [mono48]);
        open(stereo);
        await waitForTracks(driver, [mono48, stereo48]);
        await exercise(driver);
        copyFileSync(join(audio, "invalid.wav"), mono);
        open(mono);
        await driver.wait(until.elementLocated(By.css("[role=alert]")), 30000);
        await save(driver, "reload-failed");
        copyFileSync(stereo, mono);
        await driver.findElement(By.xpath("//button[.='Reload']")).click();
        // Desktop retains the warning until Ignore. The channel count shows
        // that the retry loaded the replacement even while the warning is up.
        await driver.wait(
          async () => (await driver.findElements(By.css("canvas[class*='ampAxis']"))).length === 4,
          30000,
        );
        await driver.findElement(By.xpath("//button[.='Ignore']")).click();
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
        await waitForTracks(driver, [mono48]);
        await checkSettings(driver);
        await save(driver, "complete");
      },
      true,
    );
  } finally {
    // Also stop the WebKitWebDriver subprocess when a session cannot start.
    if (server.pid && server.exitCode === null) process.kill(-server.pid, "SIGTERM");
  }
}
test().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
