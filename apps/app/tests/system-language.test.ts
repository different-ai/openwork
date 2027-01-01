import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "https://fixture.invalid/" });
const { QueryClient } = await import("@tanstack/react-query");
const { currentLocale, initLocale, LANGUAGE_PREF_KEY, setLocale, systemLanguage } = await import("../src/i18n");
const { startInSystemLanguage } = await import("../src/react-app/shell/system-language");

const originalFetch = globalThis.fetch;
let requests: string[] = [];

function serveFeatures(features: Record<string, boolean>) {
  Reflect.set(globalThis, "fetch", async (input: RequestInfo | URL) => {
    requests.push(new URL(input instanceof Request ? input.url : input).pathname);
    return Response.json({ features });
  });
}

function useComputerLanguages(languages: string[]) {
  Object.defineProperty(window.navigator, "languages", { value: languages, configurable: true });
}

beforeEach(() => {
  requests = [];
  setLocale("en");
  window.localStorage.removeItem(LANGUAGE_PREF_KEY);
});

afterEach(() => {
  Reflect.set(globalThis, "fetch", originalFetch);
  Reflect.deleteProperty(window.navigator, "languages");
  setLocale("en");
  window.localStorage.removeItem(LANGUAGE_PREF_KEY);
});

afterAll(async () => { if (ownedDom) await GlobalRegistrator.unregister(); });

test.each([
  [["es-ES"], "es"],
  [["pt-PT"], "pt-BR"],
  [["fr-CA"], "fr"],
  [["zh-CN"], "zh"],
  [["zh-TW", "ja-JP"], "ja"],
  [["de-DE", "it-IT"], "it"],
  [["en-US", "fr-FR"], "en"],
  [["not a language", "ru"], "ru"],
  [["de-DE"], "en"],
  [[], "en"],
])("a computer set to %p starts in %s", (preferred, language) => {
  expect(systemLanguage(preferred)).toBe(language);
});

test("the first start follows the computer and keeps that language", async () => {
  useComputerLanguages(["fr-FR"]);
  serveFeatures({ systemLanguage: true });
  initLocale();
  await startInSystemLanguage(new QueryClient());
  expect(currentLocale()).toBe("fr");
  expect(document.documentElement.getAttribute("lang")).toBe("fr");

  useComputerLanguages(["it-IT"]);
  serveFeatures({ systemLanguage: false });
  expect(initLocale()).toBe("fr");
});

test("the app stays in English while the feature is off", async () => {
  useComputerLanguages(["fr-FR"]);
  serveFeatures({});
  await startInSystemLanguage(new QueryClient());
  expect(currentLocale()).toBe("en");
  expect(window.localStorage.getItem(LANGUAGE_PREF_KEY)).toBeNull();
});

test("a language the person chose always wins, without asking for features", async () => {
  useComputerLanguages(["fr-FR"]);
  serveFeatures({ systemLanguage: true });
  setLocale("it");
  await startInSystemLanguage(new QueryClient());
  expect(currentLocale()).toBe("it");
  expect(requests).toEqual([]);
});

test("a computer in English starts without asking for features", async () => {
  useComputerLanguages(["en-US"]);
  serveFeatures({ systemLanguage: true });
  await startInSystemLanguage(new QueryClient());
  expect(requests).toEqual([]);
});

test("startup continues in English when the features cannot be read", async () => {
  useComputerLanguages(["fr-FR"]);
  Reflect.set(globalThis, "fetch", (_input: RequestInfo | URL, init?: RequestInit) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new Error("stopped waiting")));
  }));
  const started = performance.now();
  await startInSystemLanguage(new QueryClient());
  expect(performance.now() - started).toBeLessThan(4_000);
  expect(currentLocale()).toBe("en");
});
