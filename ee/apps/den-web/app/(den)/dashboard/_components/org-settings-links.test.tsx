import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { OrgSettingsLinks } from "./org-settings-links";

test("the On this page navigation links only to the supplied sections, in order", () => {
  const sections = [
    { id: "security", label: "Security" },
    { id: "general", label: "General" },
  ] as const;
  const html = renderToStaticMarkup(<OrgSettingsLinks sections={sections} />);
  const nav = html.match(/<nav\b[^>]* aria-label="On this page"[^>]*>([\s\S]*?)<\/nav>/);
  assert.ok(nav, "Expected a navigation landmark labeled On this page");
  assert.deepEqual(
    Array.from(nav[1].matchAll(/<a\b[^>]* href="([^"]+)"/g), ([, href]) => href),
    ["#security", "#general"],
  );
});
