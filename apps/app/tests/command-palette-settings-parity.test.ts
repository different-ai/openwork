import { afterAll, afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
const { getSettingsNavGroups } = await import("../src/react-app/domains/settings/shell/settings-page");
const { buildCommandPaletteSettingsItems } = await import("../src/react-app/shell/command-palette-settings");
const { resolveDesktopSettings } = await import("../src/react-app/kernel/desktop-settings");
const { defineExtension } = await import("../src/react-app/kernel/mods/kit");

afterEach(() => {
  Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__");
});

afterAll(async () => {
  if (ownedDom) await GlobalRegistrator.unregister();
});

function paletteSettingsIds() {
  return buildCommandPaletteSettingsItems({
    developerMode: false,
    capabilities: { autoUpdate: false },
    onOpenSettings: () => {},
    onOpenExtensions: () => {},
  }).map((item) => item.id);
}

test("on desktop, Cmd+K offers every settings page the sidebar shows, including Computer use", () => {
  Reflect.set(window, "__OPENWORK_ELECTRON__", {});
  const nav = getSettingsNavGroups({ developerMode: false, capabilities: { autoUpdate: false }, checkRestriction: () => false });
  const ids = paletteSettingsIds();
  for (const tab of [...nav.hub, ...nav.workspace, ...nav.global, ...nav.cloud]) {
    expect(ids).toContain(`settings:${tab}`);
  }
  expect(ids).toContain("settings:computer");
  expect(ids).toContain("settings:devices");
});

test("in a browser, Cmd+K leaves out Computer use like the sidebar does", () => {
  expect(paletteSettingsIds()).not.toContain("settings:computer");
});

test("a settings rule removes nested entries and direct aliases without relaxing host restrictions", async () => {
  const seen = new Set<string>();
  const source = defineExtension({
    id: "restricted", version: 1,
    contributes: { "desktop.settings": [{
      id: "panels", version: 1,
      evaluate(facts) {
        if (Object.isFrozen(facts) && Object.keys(facts).length === 1) seen.add(facts.tab);
        if (facts.tab === "extensions") return "ask";
        if (facts.tab === "advanced") throw new Error("unavailable");
        return facts.tab === "environment" ? "deny" : "pass";
      },
    }] },
  });
  const access = await resolveDesktopSettings(source.contributes["desktop.settings"] ?? []);
  const settings = { access, developerMode: true, capabilities: { autoUpdate: true } };
  const nav = getSettingsNavGroups({ ...settings, checkRestriction: () => false });
  expect(nav.global).not.toContain("environment");
  expect(nav.global).toContain("appearance");
  expect(nav.workspace).not.toContain("extensions");
  expect(nav.workspace).not.toContain("advanced");
  expect(access("skills")).toBe(false);
  expect(access("connect")).toBe(false);
  expect(access("recovery")).toBe(false);
  expect(seen.has("environment")).toBe(true);
  expect(seen.has("recovery")).toBe(false);
  const items = buildCommandPaletteSettingsItems({ ...settings, onOpenSettings() {}, onOpenExtensions() {} });
  expect(items.some(item => /^settings:(extensions|advanced|environment)/.test(item.id))).toBe(false);
  expect(items.some(item => item.id === "settings:appearance")).toBe(true);
  expect(getSettingsNavGroups({ ...settings, checkRestriction: () => true }).global).toEqual([]);
});

test("the account stays reachable even if no settings checks pass", async () => {
  const access = await resolveDesktopSettings([{ id: "all", version: 1, evaluate: () => "deny" }]);
  expect(access("general")).toBe(false);
  expect(access("cloud-account")).toBe(true);
  expect((await resolveDesktopSettings([]))("environment")).toBe(true);
});
