const assert = require("node:assert/strict");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { By, Key, Select, until } = require("selenium-webdriver");
const { PNG } = require("pngjs");

const mac = process.platform === "darwin";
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
const timeRuler = (driver) => element(driver, "canvas.AxisCanvas[class*='timeRuler']");
const timeMarkers = (driver, ruler) => driver.executeScript((canvas) => canvas.toDataURL(), ruler);
// VS Code uses Chromium inside an iframe even on Linux.
const isWebKitGTK = (driver) =>
  process.platform === "linux" && driver.executeScript(() => window === window.top);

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
  if (!expected.length) {
    assert.equal((await driver.findElements(By.css("[class*='OverviewBackground']"))).length, 0);
  }
}

async function capturePlot(driver, plot) {
  // WebKitGTK hit-tests even getRect(), but the Pixi canvas has pointer-events: none.
  const rect = await driver.executeScript((canvas) => {
    const { left, top, width, height } = canvas.getBoundingClientRect();
    return { left, top, width, height, innerWidth, innerHeight, inFrame: window !== window.top };
  }, plot);
  if (rect.width < 100 || rect.height < 100) return null;

  // Keep element screenshots for Chromium, including VS Code's nested webview.
  if (process.platform !== "linux" || rect.inFrame) {
    return PNG.sync.read(Buffer.from(await plot.takeScreenshot(), "base64"));
  }

  const screen = PNG.sync.read(Buffer.from(await driver.takeScreenshot(), "base64"));
  const scaleX = screen.width / rect.innerWidth;
  const scaleY = screen.height / rect.innerHeight;
  const x = Math.round(rect.left * scaleX);
  const y = Math.round(rect.top * scaleY);
  const width = Math.round(rect.width * scaleX);
  const height = Math.round(rect.height * scaleY);
  if (x < 0 || y < 0 || x + width > screen.width || y + height > screen.height) return null;
  const image = new PNG({ width, height });
  PNG.bitblt(screen, image, x, y, width, height, 0, 0);
  return image;
}

// Inspect a screenshot of Pixi's actual output. Reading the drawing buffer after
// presentation would require changing its lifetime in the production renderer.
async function renderedPlot(driver) {
  const plot = await element(driver, "[class*='viewport'] > canvas");
  await driver.wait(
    async () => {
      const image = await capturePlot(driver, plot);
      if (!image) return false;
      const colors = new Set();
      for (let y = 40; y < Math.min(image.height, 155); y += 2) {
        for (let x = 20; x < image.width - 20; x += 3)
          colors.add(image.data.readUInt32BE((y * image.width + x) * 4));
      }
      if (colors.size < 32) return false;
      writeFileSync(join(output, "plot.png"), PNG.sync.write(image));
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

async function exerciseControlPanel(driver) {
  const toggle = await element(driver, 'button[aria-controls="control-panel"]');
  const panel = await element(driver, "#control-panel");
  const viewer = await element(driver, "[class*='mainViewerWrapper']");
  const before = await viewer.getRect();
  const ruler = await timeRuler(driver);
  const markers = await timeMarkers(driver, ruler);
  await toggle.click();
  await driver.wait(until.elementIsNotVisible(panel), 5000);
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  const expanded = await viewer.getRect();
  assert.ok(expanded.width > before.width || expanded.height > before.height);
  const overview = await element(driver, "[class*='OverviewBackground']");
  const lens = await element(driver, "canvas[class*='OverviewLens']");
  const rect = (node) => driver.executeScript((el) => el.getBoundingClientRect().toJSON(), node);
  const waveformRect = await rect(overview);
  const lensRect = await rect(lens);
  const [firstTrack] = await labels(driver);
  assert.equal(lensRect.left, (await rect(firstTrack)).left);
  assert.equal(lensRect.x, waveformRect.x - 2);
  assert.equal(lensRect.y, waveformRect.y - 2);
  assert.equal(lensRect.width, waveformRect.width + 4);
  assert.equal(lensRect.height, waveformRect.height + 4);
  const viewerRect = await rect(viewer);
  assert.equal(viewerRect.right - lensRect.right, lensRect.left - viewerRect.left);
  const blend = await element(driver, 'input[aria-label="Blend"]');
  await blend.sendKeys(Key.ARROW_RIGHT);
  await driver.wait(async () => Number(await value(driver, "#blend input")) > 0.5, 5000);
  await toggle.click();
  await driver.wait(until.elementIsVisible(panel), 5000);
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  await driver.wait(
    async () => {
      const restored = await viewer.getRect();
      return restored.width === before.width && restored.height === before.height;
    },
    5000,
    "Expected the viewer to return to its original size",
  );
  // AxisCanvas redraws after layout. A pending resize can look like a successful zoom.
  await driver.wait(
    async () => (await timeMarkers(driver, ruler)) === markers,
    10000,
    "Expected the control panel to restore the original time markers",
  );
}

async function exerciseTimeline(driver) {
  const ruler = await timeRuler(driver);
  const fit = () => driver.actions().keyDown(Key.ALT).click(ruler).keyUp(Key.ALT).perform();
  const ticks = () => timeMarkers(driver, ruler);
  await fit();
  const full = await ticks();
  if (await isWebKitGTK(driver)) {
    // WebKitGTK drops modifiers on WebDriver wheel events. Use the viewer's zoom shortcut.
    await driver
      .actions()
      .keyDown(Key.CONTROL)
      .sendKeys(Key.ARROW_RIGHT)
      .keyUp(Key.CONTROL)
      .perform();
  } else if (mac) {
    // WebDriver can bypass macOS's Shift+wheel conversion to horizontal scrolling.
    await driver
      .actions()
      .keyDown(Key.ALT)
      .scroll(0, 0, 400, 0, ruler, 100)
      .keyUp(Key.ALT)
      .perform();
  } else {
    await driver
      .actions()
      .keyDown(Key.CONTROL)
      .keyDown(Key.SHIFT)
      .scroll(0, 0, 0, -400, ruler, 100)
      .keyUp(Key.SHIFT)
      .keyUp(Key.CONTROL)
      .perform();
  }
  await driver.wait(async () => (await ticks()) !== full, 10000, "Zoom must change time markers");
  const zoomed = await ticks();
  await save(driver, "zoomed");
  await driver.actions().scroll(0, 0, 160, 0, ruler, 100).perform();
  await driver.wait(async () => (await ticks()) !== zoomed, 10000, "Pan must change time markers");
  await fit();
  await driver.wait(async () => (await ticks()) === full, 10000, "Fit must restore time markers");
}

async function dragTrackUp(driver, source, target) {
  // The shorter mono row fits entirely in the viewport, even on small runners.
  // Drag upward so the drop point is clear of the bottom scroll boundary.
  await driver.executeScript((row) => {
    row.closest("[data-overlayscrollbars-viewport]").scrollTo({ top: 0, behavior: "instant" });
  }, target);
  await driver
    .actions()
    .move({ origin: source })
    .press()
    .pause(200)
    .move({ origin: source, y: -15, duration: 150 })
    .move({ origin: target, y: -50, duration: 600 })
    .move({ origin: "pointer", y: -5, duration: 100 })
    .pause(200)
    .release()
    .perform();
}

async function exercise(driver, resize, playAudio = true) {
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

  await exerciseControlPanel(driver);
  await exerciseTimeline(driver);
  const amp = await element(driver, "canvas.AxisCanvas[class*='ampAxis']");
  await driver.actions().doubleClick(amp).perform();
  const edit = await element(driver, "input[class*='ampFloatingInput']:not([hidden])");
  await driver.executeScript((input) => input.select(), edit);
  await edit.sendKeys("0.5", Key.ENTER);
  await driver.wait(until.elementIsNotVisible(edit), 5000);
  await save(driver, "axis");
  await driver.actions().keyDown(Key.ALT).click(amp).keyUp(Key.ALT).perform();
  if (resize) await resize(1280, 900);
  else await driver.manage().window().setRect({ width: 1280, height: 900 });
  await save(driver, "resized");
  [mono, stereo] = await labels(driver);

  const button = await element(driver, play);
  await driver.wait(until.elementIsEnabled(button), 10000);
  const forward = await element(driver, 'button[aria-label="Forward 1 s"]');
  if (playAudio) {
    await button.click();
    await element(driver, pause);
    await forward.click();
  } else {
    const time = "input[class*='positionInput']";
    const before = await value(driver, time);
    await forward.click();
    await driver.wait(async () => (await value(driver, time)) !== before, 5000, "Expected a seek");
  }
  await stereo.click();
  const range = await element(driver, "#dBRangeText");
  await range.click();
  await range.sendKeys(Key.SPACE);
  assert.equal((await driver.findElements(By.css(playAudio ? pause : play))).length, 1);
  // Clear in place. WebDriver can move the caret when sending keys, and blur commits the edit.
  await driver.executeScript((input) => {
    input.value = "";
  }, range);
  await range.sendKeys("80", Key.ENTER);
  // The text field updates the slider immediately. Wait for React to receive
  // the host's effective setting as well before sending the next edits.
  await driver.wait(
    async () => {
      const slider = await element(driver, "#dBRange");
      return (
        (await slider.getDomAttribute("value")) === "80" &&
        (await slider.getAttribute("value")) === "80"
      );
    },
    15000,
    "Expected the host to commit the dynamic range",
  );
  if (playAudio) {
    await (await element(driver, pause)).click();
    await element(driver, play);
  }

  await new Select(await element(driver, "#tOverlap")).selectByValue("2");
  await new Select(await element(driver, "#commonNormalize")).selectByValue("LUFS");
  await driver.wait(
    until.elementIsEnabled(await element(driver, "#commonNormalizedBInput")),
    30000,
  );
  await new Select(await element(driver, "#commonGuardClipping")).selectByValue("Limiter");
  await checkSettings(driver);
  await dragTrackUp(driver, stereo, mono);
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
  const [first] = await labels(driver);
  await first.click();
  // Selecting the first track may scroll the second row out from under the pointer.
  await driver.actions().keyDown(Key.SHIFT).sendKeys(Key.ARROW_DOWN).keyUp(Key.SHIFT).perform();
  await driver.wait(
    async () => (await driver.findElements(By.css(tracks + '[class*="_selected_"]'))).length === 2,
    5000,
    "Expected two selected tracks before deletion",
  );
  await driver.actions().sendKeys(Key.DELETE).perform();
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
