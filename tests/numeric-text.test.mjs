import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadModule } from "./load-module.mjs";

test("measurement typography keeps complete values together and units outside", async () => {
  const { default: NumericText } = await loadModule("packages/viewer/src/modules/NumericText.tsx", {
    "./NumericText.module.scss": { value: "mono" },
  });
  const render = (text) => renderToStaticMarkup(createElement(NumericText, null, text));
  assert.equal(render("-18.5 dB"), '<span class="mono">-18.5</span> dB');
  assert.equal(render("01:23:45.678"), '<span class="mono">01:23:45.678</span>');
  assert.equal(render("-∞ LUFS"), '<span class="mono">-∞</span> LUFS');
  assert.equal(render("1.2e-3 Hz"), '<span class="mono">1.2e-3</span> Hz');
  assert.equal(
    render("max -2.50 dB, total 42 samples"),
    'max <span class="mono">-2.50</span> dB, total <span class="mono">42</span> samples',
  );
});
