import assert from "node:assert/strict";
import test from "node:test";
import { vsixTarget } from "../scripts/vsix-target.mjs";

test("VSIX targets match the native addon platform and architecture", () => {
  for (const target of ["linux-x64", "win32-x64", "darwin-x64", "darwin-arm64"]) {
    assert.equal(vsixTarget(...target.split("-")), target);
  }
  assert.throws(() => vsixTarget("linux", "arm64"), /Unsupported native VSIX target/);
  assert.throws(() => vsixTarget("win32", "arm64"), /Unsupported native VSIX target/);
});
