import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/styles/theme-gray.css", import.meta.url), "utf8");
const tokens = new Map([...css.matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm)].map((match) => [match[1], match[2].trim()]));

function hex(value: string): string {
  const reference = value.match(/^var\((--[\w-]+)\)$/)?.[1];
  if (!reference) return value;
  const next = tokens.get(reference);
  if (!next) throw new Error(`${reference} is not defined by the gray theme`);
  return hex(next);
}

const channels = (color: string) => [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16));

function luminance(rgb: number[]): number {
  const [r, g, b] = rgb.map((value) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast of `text`, at `opacity`, over `surface`. */
function contrast(text: string, surface: string, opacity = 1): number {
  const back = channels(hex(surface));
  const front = channels(hex(text)).map((value, index) => value * opacity + back[index] * (1 - opacity));
  const [light, dark] = [luminance(front), luminance(back)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

describe("gray theme contrast", () => {
  const surfaces = ["var(--slate-1)", "var(--slate-2)", "var(--slate-3)"];

  test.each(["--slate-12", "--slate-11", "--slate-10", "--destructive", "--red-11", "--amber-11", "--yellow-11", "--orange-11",
    "--green-11", "--teal-11", "--cyan-11", "--sky-11", "--blue-11", "--indigo-11", "--violet-11", "--purple-11",
    "--red-10", "--green-10", "--blue-10", "--indigo-10",
  ])("%s is readable on the page, raised and hover surfaces", (name) => {
    for (const surface of surfaces) expect(contrast(`var(${name})`, surface)).toBeGreaterThanOrEqual(4.5);
  });

  test("sidebar text is readable, including the dimmed rows", () => {
    expect(contrast("var(--sidebar-foreground)", "var(--sidebar)", 0.7)).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#36393c", "var(--sidebar)")).toBeGreaterThanOrEqual(4.5);
  });

  test("filled buttons and the focus ring stand out", () => {
    expect(contrast("var(--primary-foreground)", "var(--primary)")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("var(--dls-accent-fg)", "var(--dls-accent)")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("var(--ring)", "var(--palette-gray-field)")).toBeGreaterThanOrEqual(3);
  });
});

describe("choosing the gray theme", () => {
  const original = { window: globalThis.window, document: globalThis.document };
  afterEach(() => Object.assign(globalThis, original));

  test("is stored, draws on the light base and leaves no trace when changed", async () => {
    const stored = new Map<string, string>();
    const sentToDesktop: unknown[] = [];
    const root: Record<"dataset" | "style", Record<string, string>> = { dataset: {}, style: {} };
    Object.assign(globalThis, {
      document: { documentElement: root },
      window: {
        localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) },
        __OPENWORK_ELECTRON__: { invokeDesktop: async (_name: string, mode: unknown) => { sentToDesktop.push(mode); } },
      },
    });
    const theme = await import("../src/app/theme");

    theme.setThemeMode("gray");
    expect(root.dataset).toEqual({ theme: "light", palette: "gray" });
    expect(root.style.colorScheme).toBe("light");
    expect(theme.getResolvedThemeMode()).toBe("light");
    expect([...stored.values()]).toEqual(["gray"]);

    theme.setThemeMode("dark");
    expect(root.dataset).toEqual({ theme: "dark" });
    expect(sentToDesktop).toEqual(["gray", "dark"]);
  });
});
