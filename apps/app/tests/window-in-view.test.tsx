/** @jsxImportSource react */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });

const { focusManager, QueryClient, QueryClientProvider, timeoutManager } = await import("@tanstack/react-query");
const { createDenClient } = await import("../src/app/lib/den");
const { subscribeCloudProviderSyncTriggers } = await import("../src/react-app/domains/cloud/use-cloud-provider-auto-sync");
const { useToolApprovals } = await import("../src/react-app/domains/tool-approvals/tool-approvals-stack");
const { isWindowInView, pauseQueryPollingOutOfView, subscribeWindowInView } = await import("../src/react-app/infra/window-in-view");

const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The desktop window keeps backgroundThrottling off so agent runs continue
// while it is hidden. The page then always reports "visible", so the desktop
// bridge is what says whether the window is really on screen.
function installDesktopWindow() {
  let inView = true;
  const listeners = new Set<(inView: boolean) => void>();
  window.__OPENWORK_ELECTRON__ = {
    windowInView: {
      get: () => inView,
      onChange: (callback) => {
        listeners.add(callback);
        return () => { listeners.delete(callback); };
      },
    },
  };
  return {
    listeners,
    report(next: boolean) {
      inView = next;
      for (const listener of [...listeners]) listener(next);
    },
  };
}

function restoreDefaultFocusTracking() {
  focusManager.setEventListener((onFocus) => {
    const listener = () => onFocus();
    window.addEventListener("visibilitychange", listener, false);
    return () => window.removeEventListener("visibilitychange", listener);
  });
  focusManager.setFocused(undefined);
}

afterEach(() => {
  delete window.__OPENWORK_ELECTRON__;
  restoreDefaultFocusTracking();
  document.body.innerHTML = "";
});

afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownedDom) await GlobalRegistrator.unregister();
});

describe("window in view signal", () => {
  test("a browser tab without the desktop bridge follows page visibility only", () => {
    expect(document.visibilityState).toBe("visible");
    expect(isWindowInView()).toBe(true);
  });

  test("the desktop bridge overrides a page that always reports visible", () => {
    const desktop = installDesktopWindow();
    const seen: boolean[] = [];
    const stop = subscribeWindowInView((inView) => seen.push(inView));

    expect(isWindowInView()).toBe(true);
    desktop.report(false);
    expect(document.visibilityState).toBe("visible");
    expect(isWindowInView()).toBe(false);
    desktop.report(false);
    desktop.report(true);
    expect(seen).toEqual([false, true]);

    stop();
    expect(desktop.listeners.size).toBe(0);
    desktop.report(false);
    expect(seen).toEqual([false, true]);
  });

  test("query focus tracking is left alone outside the desktop app", () => {
    pauseQueryPollingOutOfView();
    focusManager.setFocused(false);
    expect(focusManager.isFocused()).toBe(false);
    focusManager.setFocused(undefined);
    expect(focusManager.isFocused()).toBe(true);
  });

  test("query focus follows the desktop window, including one that starts out of view", () => {
    const desktop = installDesktopWindow();
    desktop.report(false);
    pauseQueryPollingOutOfView();
    const stop = focusManager.subscribe(() => {});
    expect(focusManager.isFocused()).toBe(false);
    desktop.report(true);
    expect(focusManager.isFocused()).toBe(true);
    stop();
  });
});

describe("polling while the desktop window is out of view", () => {
  let root: Root | null = null;
  const realTimers = {
    setTimeout: (callback: () => void, delay?: number) => globalThis.setTimeout(callback, delay),
    clearTimeout: (id: ReturnType<typeof globalThis.setTimeout> | undefined) => globalThis.clearTimeout(id),
    setInterval: (callback: () => void, delay?: number) => globalThis.setInterval(callback, delay),
    clearInterval: (id: ReturnType<typeof globalThis.setInterval> | undefined) => globalThis.clearInterval(id),
  };
  let intervals: Array<{ callback: () => void; delay: number }> = [];

  beforeEach(() => {
    intervals = [];
    timeoutManager.setTimeoutProvider({
      ...realTimers,
      setInterval: (callback, delay) => {
        intervals.push({ callback, delay: delay ?? 0 });
        return intervals.length;
      },
      clearInterval: () => {},
    });
  });

  afterEach(async () => {
    if (root) await act(async () => root?.unmount());
    root = null;
    timeoutManager.setTimeoutProvider(realTimers);
  });

  async function settle() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }

  test("the tool approvals poll pauses out of view and refreshes once on return", async () => {
    const desktop = installDesktopWindow();
    pauseQueryPollingOutOfView();

    const client = createDenClient({ baseUrl: "https://den.example.test", token: "test-token" });
    let reads = 0;
    client.listToolApprovals = async () => {
      reads += 1;
      return { items: [] };
    };
    const scope = { client, denBaseUrl: "https://den.example.test", organizationId: "org_1", principal: "user_1" };
    const queryClient = new QueryClient();

    function Harness() {
      useToolApprovals(scope);
      return null;
    }
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(<QueryClientProvider client={queryClient}><Harness /></QueryClientProvider>);
    });
    await settle();
    expect(reads).toBe(1);
    const poll = intervals.find((entry) => entry.delay === 10_000);
    if (!poll) throw new Error("Expected the 10 s tool approvals poll");

    poll.callback();
    await settle();
    expect(reads).toBe(2);

    desktop.report(false);
    poll.callback();
    poll.callback();
    await settle();
    expect(reads).toBe(2);

    desktop.report(true);
    await settle();
    expect(reads).toBe(3);

    poll.callback();
    await settle();
    expect(reads).toBe(4);
    queryClient.clear();
  });

  test("a poll that asks to run in the background keeps going out of view", async () => {
    const desktop = installDesktopWindow();
    pauseQueryPollingOutOfView();
    const { useQuery } = await import("@tanstack/react-query");
    const queryClient = new QueryClient();
    let reads = 0;

    function Harness() {
      useQuery({
        queryKey: ["background-poll"],
        queryFn: () => { reads += 1; return reads; },
        refetchInterval: 60_000,
        refetchIntervalInBackground: true,
        retry: false,
      });
      return null;
    }
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(<QueryClientProvider client={queryClient}><Harness /></QueryClientProvider>);
    });
    await settle();
    expect(reads).toBe(1);

    desktop.report(false);
    intervals.find((entry) => entry.delay === 60_000)?.callback();
    await settle();
    expect(reads).toBe(2);
    queryClient.clear();
  });

  test("cloud provider sync skips its interval out of view and syncs on return", () => {
    const desktop = installDesktopWindow();
    const reasons: string[] = [];
    let now = 0;
    let fire = () => {};
    const realSetInterval = globalThis.setInterval;
    globalThis.setInterval = Object.assign((callback: () => void) => {
      fire = callback;
      return realSetInterval(() => {}, 1_000_000);
    }, realSetInterval);
    let stop = () => {};
    try {
      stop = subscribeCloudProviderSyncTriggers({
        windowTarget: new EventTarget(),
        isInView: isWindowInView,
        subscribeInView: subscribeWindowInView,
        sync: (reason) => reasons.push(reason),
        minResumeIntervalMs: 15_000,
        now: () => now,
      });
    } finally {
      globalThis.setInterval = realSetInterval;
    }

    fire();
    expect(reasons).toEqual(["app_resume"]);

    now += 300_000;
    desktop.report(false);
    fire();
    expect(reasons).toEqual(["app_resume"]);

    now += 300_000;
    desktop.report(true);
    expect(reasons).toEqual(["app_resume", "app_resume"]);
    stop();
  });
});
