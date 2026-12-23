import assert from "node:assert/strict";
import test from "node:test";
import { nativeThemeSource, windowsTitleBarOverlay } from "./native-theme.mjs";

const systemColor = (name) => ({ "3d-face": "#f0f0f0ff", "button-text": "#000000ff" })[name];

test("gray uses the light system theme and the others pass through", () => {
  assert.equal(nativeThemeSource("gray"), "light");
  for (const mode of ["light", "dark", "system"]) assert.equal(nativeThemeSource(mode), mode);
});

test("only gray lets the page show behind the Windows caption buttons", () => {
  assert.deepEqual(windowsTitleBarOverlay("gray", systemColor), { color: "#00000000", symbolColor: "#202124" });
  for (const mode of ["light", "dark", "system"]) {
    assert.deepEqual(windowsTitleBarOverlay(mode, systemColor), { color: "#f0f0f0ff", symbolColor: "#000000ff" });
  }
});
