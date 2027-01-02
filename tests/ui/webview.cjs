const { copyFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { By, error, until } = require("selenium-webdriver");
const {
  VSBrowser,
  ActivityBar,
  WebView,
  Workbench,
  BottomBarPanel,
  InputBox,
  EditorView,
} = require("vscode-extension-tester");
const {
  mono48,
  stereo48,
  mono24,
  checkWindow,
  waitForTracks,
  exercise,
  save,
  checkSettings,
  removeSelection,
} = require("./viewer.cjs");

describe("Installed native VSIX", function () {
  this.timeout(240000);
  it("renders Explorer imports, recovers from reload and restores the workspace", async function () {
    await checkWindow(VSBrowser.instance.driver, async (driver) => {
      await VSBrowser.instance.setSize(1440, 960);
      // A newly visible webview can take focus while the command palette opens.
      const runCommand = (command) =>
        driver.wait(
          async () => {
            try {
              await new Workbench().executeCommand(command);
              return true;
            } catch (err) {
              if (err instanceof error.ElementNotInteractableError) return false;
              throw err;
            }
          },
          15000,
          command,
        );
      const leave = async () => driver.switchTo().defaultContent();
      const enter = async () => {
        const deadline = Date.now() + 30000;
        await driver.wait(
          async () => {
            try {
              await new WebView().switchToFrame(deadline - Date.now());
              return true;
            } catch (err) {
              // ExTester wraps a stale outer frame in a plain Error.
              if (
                !(err instanceof error.StaleElementReferenceError) &&
                !(err instanceof error.NoSuchElementError) &&
                !(err instanceof error.NoSuchFrameError) &&
                !err.message.startsWith("WebviewMixin.switchToFrame: outer iframe became stale")
              )
                throw err;
              await leave();
              return false;
            }
          },
          30000,
          "Expected a stable VS Code webview",
        );
      };
      const openExplorerMenu = async (names) => {
        const explorer = await new ActivityBar().getViewControl("Explorer");
        const section = await (
          await explorer.openView()
        )
          .getContent()
          .getSection(async (s) => (await s.getTitle()).toLowerCase() === "audio");
        await section.expand();
        // An expanded folder can put a nested mono.wav before the root mono.wav.
        const items =
          names.length === 1 ? await section.getVisibleItems() : await section.openItem(names[0]);
        for (const item of items) {
          if (
            (await item.getAttribute("aria-level")) === String(names.length) &&
            (await item.getLabel()) === names.at(-1)
          ) {
            return item.openContextMenu();
          }
        }
        throw Error("Missing Explorer entry " + names.join("/"));
      };
      const fileMenu = async (...names) => {
        await leave();
        try {
          return await openExplorerMenu(names);
        } catch (err) {
          // VS Code can dismiss the menu or replace the Explorer row. Look it up again.
          if (err.name !== "TimeoutError" && err.name !== "StaleElementReferenceError") throw err;
          return openExplorerMenu(names);
        }
      };
      const selectFirstTab = async () => {
        const item = await driver.wait(
          until.elementLocated(
            By.xpath("//div[contains(@class,'quick-input-list')]//span[.='Thesia 1']"),
          ),
          15000,
        );
        await driver.wait(until.elementIsVisible(item), 5000);
        await item.click();
      };
      const open = async (...names) => {
        const menu = await fileMenu(...names);
        await menu.select("Open in Thesia...");
        await selectFirstTab();
        await enter();
      };
      const waitForSelection = async (index) => {
        await driver.wait(
          async () => {
            const rows = await driver.findElements(By.css("[data-track-id][data-handler-id]"));
            const selected = await Promise.all(
              rows.map(async (row) => (await row.getAttribute("class")).includes("_selected_")),
            );
            return selected[index] && selected.filter(Boolean).length === 1;
          },
          10000,
          `Expected only row ${index} to be selected`,
        );
      };
      const openWith = async (name) => {
        const menu = await fileMenu(name);
        const items = await menu.getItems();
        const labels = await Promise.all(items.map((item) => item.getLabel()));
        const openWith = labels.find((label) => label.startsWith("Open With"));
        if (!openWith) throw Error("Missing Explorer Open With action");
        await menu.select(openWith);
        await (await InputBox.create()).selectQuickPick("Thesia");
        await enter();
      };
      await openWith("mono.wav");
      await waitForTracks(driver, [mono48]);
      await openWith("stereo.wav");
      await waitForTracks(driver, [mono48, stereo48]);

      await exercise(driver, async (width, height) => {
        // Electron's native resize command switches out of the Webview.
        await VSBrowser.instance.setSize(width, height);
        await enter();
      });
      await leave();
      const panel = new BottomBarPanel();
      // Opening Output can rebuild its channel selector while extensions register.
      const output = await driver.wait(
        async () => {
          try {
            const view = await panel.openOutputView();
            await view.selectChannel("Thesia");
            return view;
          } catch (err) {
            if (err instanceof error.StaleElementReferenceError) return false;
            throw err;
          }
        },
        15000,
        "Expected the Thesia output channel",
      );
      const metrics = await driver.wait(
        async () => {
          const log = await output.getText();
          return log.includes("First tile rendered") && log;
        },
        15000,
        "Expected extension host rendering metrics",
      );
      writeFileSync(join(process.env.THESIA_ARTIFACTS, "thesia.log"), metrics);
      await panel.closePanel();
      await open("invalid.wav");
      await driver.wait(
        until.elementLocated(By.xpath("//details//p[contains(.,'invalid.wav')]")),
        30000,
      );
      await waitForTracks(driver, [stereo48, mono48]);
      const mono = join(process.env.THESIA_AUDIO, "mono.wav");
      copyFileSync(join(process.env.THESIA_AUDIO, "invalid.wav"), mono);
      await driver.findElement(By.css("[data-track-id='0']")).click();
      await openWith("mono.wav");
      const alert = await driver.wait(until.elementLocated(By.css("[role=alert]")), 30000);
      copyFileSync("samples/sample_48k.wav", mono);
      await driver.findElement(By.xpath("//button[.='Reload']")).click();
      await driver.wait(until.stalenessOf(alert), 30000);
      await open("mono.wav");
      await open("other", "mono.wav");
      await waitForTracks(driver, [stereo48, mono48, mono24]);
      await driver.wait(
        until.elementLocated(By.xpath("//div[@data-track-id]//span[.='other']")),
        15000,
      );
      await save(driver, "duplicates");
      await waitForSelection(2);
      const lastRowVisible = (reset = false) =>
        driver.executeScript((reset) => {
          const row = document.querySelectorAll("[data-track-id][data-handler-id]")[2];
          const viewport = row.closest("[data-overlayscrollbars-viewport]");
          if (reset) viewport.scrollTo({ top: 0, behavior: "instant" });
          const rect = row.getBoundingClientRect();
          return rect.top + rect.height / 2 < viewport.getBoundingClientRect().bottom;
        }, reset);
      if (await lastRowVisible(true)) throw Error("Expected the selected track below the viewport");
      await open("other", "mono.wav");
      await driver.wait(() => lastRowVisible(), 10000, "Reopening must reveal the selected track");
      await leave();
      // Open settings while there is only one group. Moving a webview can
      // take focus back before a subsequent command opens settings.
      await runCommand("Preferences: Open User Settings (JSON)");
      const activeSettings = By.css(
        '.editor-group-container.active .tab.active[aria-label^="settings.json"]',
      );
      await driver.wait(until.elementLocated(activeSettings), 15000);
      await (await fileMenu("stereo.wav")).select("Open in New Thesia Tab");
      await enter();
      await waitForTracks(driver, [stereo48]);
      await leave();
      await runCommand("View: Move Editor into Right Group");
      // The restored webview can take focus. Check the selected tab in
      // each group independently of which group has keyboard focus.
      const leftGroup = By.css(
        '.editor-group-container:has(.tab[aria-label^="Thesia 1"]) .tab.active[aria-label^="settings.json"]',
      );
      const secondTab = By.css('.tab.active[aria-label^="Thesia 2"]');
      await driver.wait(until.elementLocated(leftGroup), 15000);
      await driver.wait(until.elementLocated(secondTab), 15000);
      const windowStart = () => driver.executeScript(() => performance.timeOrigin);
      const oldWindow = await windowStart();
      await runCommand("Developer: Reload Window");
      await driver.wait(async () => (await windowStart()) !== oldWindow, 30000);
      await driver.wait(until.elementLocated(leftGroup), 60000);
      await driver.wait(until.elementLocated(secondTab), 60000).click();
      // The tab appears before its restored webview takes focus, which can
      // dismiss the command palette while ExTester selects the move command.
      await enter();
      await waitForTracks(driver, [stereo48]);
      await leave();
      await runCommand("View: Move Editor into Left Group");
      await enter();
      await waitForTracks(driver, [stereo48]);
      await leave();
      // The active tab has only stereo.wav. Reopen the 48 kHz file in the
      // background tab, which also contains a different file named mono.wav.
      await openWith("mono.wav");
      await waitForTracks(driver, [stereo48, mono48, mono24]);
      await waitForSelection(1);
      await leave();
      await runCommand("Thesia: Show Tab...");
      await selectFirstTab();
      await enter();
      await waitForTracks(driver, [stereo48, mono48, mono24]);
      await checkSettings(driver);
      await openWith("stereo.wav");
      await waitForTracks(driver, [stereo48, mono48, mono24]);
      await waitForSelection(0);
      await save(driver, "shared-editor");
      await removeSelection(driver);
      await leave();
      await new EditorView().closeEditor("Thesia 2");
      await runCommand("Thesia: New Tab");
      await enter();
      await driver.wait(until.elementLocated(By.css("[class*='mainViewerWrapper']")), 30000);
      await waitForTracks(driver, []);
      await save(driver, "complete");
    });
  });
});
