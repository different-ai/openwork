/** @jsxImportSource react */
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ThemeMode } from "../src/app/theme";
import { ThemeSection } from "../src/react-app/domains/settings/appearance/theme-section";
import { ComposerFrame } from "../src/react-app/domains/session/surface/composer/composer-frame";

const offersGray = (themeMode: ThemeMode, grayThemeEnabled: boolean) =>
  renderToStaticMarkup(
    <ThemeSection busy={false} themeMode={themeMode} setThemeMode={() => {}} grayThemeEnabled={grayThemeEnabled} />,
  ).includes('aria-label="Gray"');

test("the gray theme appears only when its feature is on", () => {
  expect(offersGray("light", false)).toBe(false);
  expect(offersGray("light", true)).toBe(true);
});

test("someone already using gray still sees it after the feature is turned off", () => {
  expect(offersGray("gray", false)).toBe(true);
});

test("the message box carries the marker the gray theme paints white", () => {
  expect(renderToStaticMarkup(<ComposerFrame>Draft</ComposerFrame>)).toContain("data-composer-frame");
});
