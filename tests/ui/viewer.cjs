const assert = require("node:assert/strict");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { By, Key, Select, until } = require("selenium-webdriver");
const { PNG } = require("pngjs");

const output = process.env.THESIA_ARTIFACTS;
const tracks = "[data-track-id][data-handler-id]";
const mono48 = { name: "mono.wav", rate: "48 kHz" };
const stereo48 = { name: "stereo.wav", rate: "48 kHz" };
const mono24 = { name: "mono.wav", rate: "24 kHz" };
const play = 'button[aria-label="Play"]';
const pause = 'button[aria-label="Pause"]';
const element = (driver, selector) => driver.wait(until.elementLocated(By.css(selector)), 30000);
const value = async (driver, selector) => (await element(driver, selector)).getAttribute("value");
const labels = (driver) => driver.findElements(By.css(tracks));

async function save(driver, name) {
  writeFileSync(join(output, name + ".png"), await driver.takeScreenshot(), "base64");
}

async function checkWindow(driver, run, desktop = false) {
  try {
    if (desktop) await driver.manage().window().setRect({ width: 1440, height: 960 });
    await run(driver);
  } catch (error) {
    await save(driver, "failed").catch(console.error);
    await driver
      .getPageSource()
      .then((html) => writeFileSync(join(output, "page.html"), html))
      .catch(console.error);
    throw error;
  } finally {
    if (desktop) await driver.quit();
  }
}

async function waitForTracks(driver, expected) {
  await driver.wait(
    async () => {
      const rows = await driver.executeScript(
        (selector) =>
          Array.from(document.querySelectorAll(selector), (row) =>
            Array.from(row.querySelectorAll("span"), (span) => span.textContent),
          ),
        tracks,
      );
      return (
        rows.length === expected.length &&
        expected.every(({ name, rate }, i) => rows[i].includes(name) && rows[i].includes(rate))
      );
    },
    45000,
    "Expected tracks " + expected.map(({ name, rate }) => `${name} (${rate})`).join(", "),
  );
}

// Inspect a screenshot of Pixi's actual output. Reading the drawing buffer after
// presentation would require changing its lifetime in the production renderer.
async function renderedPlot(driver) {
  const plot = await element(driver, "[class*='viewport'] > canvas");
  await driver.wait(
    async () => {
      const { width, height } = await plot.getRect();
      if (width < 100 || height < 100) return false;
      const screenshot = await plot.takeScreenshot();
      const image = PNG.sync.read(Buffer.from(screenshot, "base64"));
      const colors = new Set();
      for (let y = 40; y < Math.min(image.height, 155); y += 2) {
        for (let x = 20; x < image.width - 20; x += 3)
          colors.add(image.data.readUInt32BE((y * image.width + x) * 4));
      }
      if (colors.size < 32) return false;
      writeFileSync(join(output, "plot.png"), screenshot, "base64");
      return true;
    },
    45000,
    "Expected a painted spectrogram",
  );
  assert.ok(
    await driver.executeScript((canvas) => {
      const context = canvas.getContext("webgl2") || canvas.getContext("webgl");
      return context && !context.isContextLost();
    }, plot),
  );
}

async function exerciseTimeline(driver) {
  const ruler = await element(driver, "canvas.AxisCanvas[class*='timeRuler']");
  const fit = () => driver.actions().keyDown(Key.ALT).click(ruler).keyUp(Key.ALT).perform();
  const ticks = () => driver.executeScript((canvas) => canvas.toDataURL(), ruler);
  await fit();
  const full = await ticks();
  await driver
    .actions()
    .keyDown(Key.CONTROL)
    .keyDown(Key.SHIFT)
    .scroll(0, 0, 0, -400, ruler, 100)
    .keyUp(Key.SHIFT)
    .keyUp(Key.CONTROL)
    .perform();
  await driver.wait(async () => (await ticks()) !== full, 10000, "Zoom must change time markers");
  const zoomed = await ticks();
  await save(driver, "zoomed");
  await driver.actions().scroll(0, 0, 160, 0, ruler, 100).perform();
  await driver.wait(async () => (await ticks()) !== zoomed, 10000, "Pan must change time markers");
  await fit();
  await driver.wait(async () => (await ticks()) === full, 10000, "Fit must restore time markers");
}

async function dragTrackDown(driver, source, target) {
  const { start, end } = await driver.executeScript(
    (from, to) => {
      const viewport = to.closest("[data-overlayscrollbars-viewport]");
      const bottom = Math.min(viewport.getBoundingClientRect().bottom, window.innerHeight);
      const dropY = () => {
        const rect = to.getBoundingClientRect();
        return Math.round(rect.top + rect.height / 2) + 15;
      };
      // Keep the drop point in view while leaving room to start on the source.
      viewport.scrollTo({
        top: Math.max(0, viewport.scrollTop + dropY() - bottom + 20),
        behavior: "instant",
      });
      // Selenium measures offsets from the in-view center, including inside a Webview.
      const offset = (row, y) => {
        const rect = row.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        if (!row.contains(document.elementFromPoint(x, y)))
          throw Error("Track drag point obscured");
        const top = Math.max(0, rect.top);
        const bottom = Math.min(window.innerHeight, rect.bottom);
        return y - Math.floor((top + bottom) / 2);
      };
      return {
        start: offset(from, Math.floor(from.getBoundingClientRect().bottom) - 40),
        end: offset(to, dropY()),
      };
    },
    source,
    target,
  );
  await driver
    .actions()
    .move({ origin: source, y: start })
    .press()
    .pause(200)
    .move({ origin: source, y: start + 15, duration: 200 })
    .move({ origin: target, y: end, duration: 500 })
    .pause(200)
    .release()
    .perform();
}

async function exercise(driver, resize) {
  let [mono, stereo] = await labels(driver);
  await driver.wait(
    async () => (await stereo.getRect()).height > 2 * (await mono.getRect()).height,
    30000,
  );
  await mono.click();
  await renderedPlot(driver);
  const elapsed = await driver.executeScript(() => performance.now());
  writeFileSync(
    join(output, "metrics.json"),
    JSON.stringify({ paintObservedMsSinceNavigation: elapsed }),
  );
  await save(driver, "loaded");

  await exerciseTimeline(driver);
  const amp = await element(driver, "canvas.AxisCanvas[class*='ampAxis']");
  await driver.actions().doubleClick(amp).perform();
  const edit = await element(driver, "input[class*='ampFloatingInput']:not([hidden])");
  await edit.sendKeys(Key.chord(Key.CONTROL, "a"), "0.5", Key.ENTER);
  await driver.wait(until.elementIsNotVisible(edit), 5000);
  await save(driver, "axis");
  await driver.actions().keyDown(Key.ALT).click(amp).keyUp(Key.ALT).perform();
  if (resize) await resize(1280, 900);
  else await driver.manage().window().setRect({ width: 1280, height: 900 });
  await save(driver, "resized");
  [mono, stereo] = await labels(driver);

  const button = await element(driver, play);
  await driver.wait(until.elementIsEnabled(button), 10000);
  await button.click();
  await element(driver, pause);
  await (await element(driver, 'button[aria-label="Forward 1 s"]')).click();
  await stereo.click();
  const blend = await element(driver, "#blend input");
  await blend.sendKeys(Key.ARROW_RIGHT);
  await driver.wait(async () => Number(await value(driver, "#blend input")) > 0.5, 5000);
  const range = await element(driver, "#dBRangeText");
  await range.click();
  await range.sendKeys(Key.SPACE);
  assert.equal((await driver.findElements(By.css(pause))).length, 1);
  await range.sendKeys(Key.chord(Key.CONTROL, "a"), "80", Key.ENTER);
  await driver.wait(async () => (await value(driver, "#dBRange")) === "80", 5000);
  await (await element(driver, pause)).click();
  await element(driver, play);

  await new Select(await element(driver, "#tOverlap")).selectByValue("2");
  await new Select(await element(driver, "#commonNormalize")).selectByValue("LUFS");
  await driver.wait(
    until.elementIsEnabled(await element(driver, "#commonNormalizedBInput")),
    30000,
  );
  await new Select(await element(driver, "#commonGuardClipping")).selectByValue("Limiter");
  await checkSettings(driver);
  await mono.click();
  await dragTrackDown(driver, mono, stereo);
  await waitForTracks(driver, [stereo48, mono48]);
  await save(driver, "reordered");
}

async function checkSettings(driver) {
  for (const [id, expected] of [
    ["dBRange", "80"],
    ["tOverlap", "2"],
    ["commonNormalize", "LUFS"],
    ["commonGuardClipping", "Limiter"],
  ]) {
    await driver.wait(
      async () => (await value(driver, "#" + id)) === expected,
      15000,
      "Expected " + id + "=" + expected,
    );
  }
  assert.ok(Number(await value(driver, "#blend input")) > 0.5);
}

async function removeSelection(driver) {
  const [first, second] = await labels(driver);
  await first.click();
  await driver
    .actions()
    .keyDown(Key.SHIFT)
    .click(second)
    .keyUp(Key.SHIFT)
    .sendKeys(Key.DELETE)
    .perform();
  await waitForTracks(driver, [mono24]);
}
module.exports = {
  mono48,
  stereo48,
  mono24,
  save,
  waitForTracks,
  exercise,
  checkSettings,
  removeSelection,
  checkWindow,
};
