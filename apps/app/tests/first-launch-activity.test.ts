import { afterAll, afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import * as inspector from "../src/app/lib/app-inspector";

GlobalRegistrator.register({ url: "https://web.example/" });
const record = spyOn(inspector, "recordInspectorEvent").mockImplementation(() => {});
let fixture = 0;
let inView = true;

async function launch(launchId = `launch-${++fixture}`) {
  Reflect.set(window, "__OPENWORK_ELECTRON__", {
    analytics: { launchId, configure: () => {}, enqueue: async () => true, flush: () => {} },
    windowInView: { get: () => inView, onChange: () => () => {} },
  });
  const analytics: typeof import("../src/app/lib/analytics") = await import(`../src/app/lib/analytics.ts?activity=${++fixture}`);
  analytics.observeFirstComposer(true, "ready", "default");
  return analytics;
}

const sent = () => record.mock.calls.flatMap(([name, data]) => name === "analytics.first_launch_activity" ? [data] : []);
const activities = () => sent().map((data) => Reflect.get(Object(data), "activity"));
const press = (selector: string) => document.querySelector(selector)?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
const type = (init: KeyboardEventInit) => document.querySelector("[data-composer-editor]")?.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));

beforeEach(() => {
  jest.useFakeTimers();
  inView = true;
  record.mockClear();
  localStorage.clear();
  sessionStorage.clear();
  location.hash = "#/session";
  document.body.innerHTML = `
    <div data-composer-editor contenteditable="true"></div>
    <div data-empty-suggestions><button id="starter">Private starter title</button></div>
    <div role="dialog"><button id="connect">Connect</button></div>
    <button id="sidebar">Private chat title</button>`;
});
afterEach(() => { jest.useRealTimers(); });
afterAll(async () => {
  record.mockRestore();
  await GlobalRegistrator.unregister();
});

test("a first launch without a draft reports each part of the app once, without its content", async () => {
  const analytics = await launch();
  press("[data-composer-editor]");
  type({ key: "x" });
  press("#starter");
  press("#connect");
  press("#sidebar");
  location.hash = "#/settings/models";
  press("#sidebar");
  location.hash = "#/onboarding";
  press("#sidebar");
  expect(activities()).toEqual(["composer", "starter", "dialog", "other", "settings", "setup"]);
  expect(JSON.stringify(sent())).not.toMatch(/Private|models|"x"/);
  analytics.syncAnalyticsPreference(false);
});

test("someone who only opens and quits is not counted as using the composer", async () => {
  const analytics = await launch();
  type({ key: "Meta", metaKey: true });
  type({ key: "q", metaKey: true });
  type({ key: "F4", altKey: true });
  jest.advanceTimersByTime(119_000);
  expect(activities()).toEqual([]);
  analytics.syncAnalyticsPreference(false);
});

test("two minutes without a draft separates a visible window from one left in the background", async () => {
  const visible = await launch();
  jest.advanceTimersByTime(120_000);
  expect(activities()).toEqual(["still_open"]);
  visible.syncAnalyticsPreference(false);

  record.mockClear();
  localStorage.clear();
  inView = false;
  const hidden = await launch();
  jest.advanceTimersByTime(120_000);
  expect(activities()).toEqual(["in_background"]);
  hidden.syncAnalyticsPreference(false);
});

test("reporting stops at the first draft, on opt-out and on later launches", async () => {
  const drafting = await launch();
  drafting.startFirstTask("typed");
  drafting.observeFirstComposer(true, "ready", "default");
  press("#sidebar");
  jest.advanceTimersByTime(120_000);
  expect(activities()).toEqual([]);

  const returning = await launch();
  press("#sidebar");
  expect(activities()).toEqual([]);
  returning.syncAnalyticsPreference(false);

  localStorage.clear();
  const optedOut = await launch();
  localStorage.setItem("openwork.preferences", JSON.stringify({ analyticsEnabled: false }));
  press("#sidebar");
  jest.advanceTimersByTime(120_000);
  expect(activities()).toEqual([]);
  optedOut.syncAnalyticsPreference(false);
});

test("reloading the window in the first launch does not repeat an activity", async () => {
  await launch("same-launch");
  press("#sidebar");
  const reloaded = await launch("same-launch");
  press("#sidebar");
  press("#starter");
  expect(activities().filter((activity) => activity === "other")).toHaveLength(1);
  expect(activities()).toContain("starter");
  reloaded.syncAnalyticsPreference(false);
});
