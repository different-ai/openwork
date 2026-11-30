/** @jsxImportSource react */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { QueryClient as QueryClientType } from "@tanstack/react-query";
import type { AutomationsDenContext } from "../src/react-app/domains/automations/use-automations";
import type { AgentScope } from "../src/react-app/domains/agents/agents-runtime";

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });

const { focusManager, QueryClient, QueryClientProvider, timeoutManager } = await import("@tanstack/react-query");
const { createDenClient, readDenSettings } = await import("../src/app/lib/den");
const { dispatchDenSessionUpdated, dispatchDenSettingsChanged } = await import("../src/app/lib/den-session-events");
const automations = await import("../src/react-app/domains/automations/use-automations");
const { useOrgFeature } = await import("../src/react-app/domains/cloud/use-org-feature");
const { agentFeatureSnapshotKey, useStandingChatFeature } = await import("../src/react-app/domains/agents/agents-extension");
const {
  CLOUD_INVENTORY_CHANGED_EVENT,
  ORG_FEATURE_POLL_BASE_MS,
  ORG_FEATURE_POLL_MAX_BACKOFF_MS,
  createOrgFeatureRefetchInterval,
  nextOrgFeaturePollDelayMs,
  subscribeOrgFeatureInvalidation,
} = await import("../src/react-app/infra/org-feature-polling");

const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

async function waitFor(condition: () => boolean, attempts = 50) {
  for (let i = 0; i < attempts && !condition(); i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

describe("org feature polling policy", () => {
  test("steady-state polling uses jittered 5-minute delays and failures back off exponentially up to cap", () => {
    expect(nextOrgFeaturePollDelayMs(0, () => 0)).toBe(240_000);
    expect(nextOrgFeaturePollDelayMs(0, () => 0.5)).toBe(ORG_FEATURE_POLL_BASE_MS);
    expect(nextOrgFeaturePollDelayMs(0, () => 1)).toBe(360_000);

    expect(nextOrgFeaturePollDelayMs(1, () => 0.5)).toBe(600_000);
    expect(nextOrgFeaturePollDelayMs(2, () => 0.5)).toBe(1_200_000);
    expect(nextOrgFeaturePollDelayMs(3, () => 0.5)).toBe(ORG_FEATURE_POLL_MAX_BACKOFF_MS);
    expect(nextOrgFeaturePollDelayMs(8, () => 1)).toBe(ORG_FEATURE_POLL_MAX_BACKOFF_MS);
    expect(nextOrgFeaturePollDelayMs(8, () => 0)).toBe(1_440_000);
  });

  test("refetchInterval stays stable across re-renders, backs off on failures, and resets on success", () => {
    const sequence = [0.25, 0.5, 0.5, 0.5, 0.75];
    let index = 0;
    const refetchInterval = createOrgFeatureRefetchInterval({
      random: () => sequence[Math.min(index++, sequence.length - 1)] ?? 0.5,
    });

    const query: {
      state: {
        status: "pending" | "error" | "success";
        dataUpdateCount: number;
        errorUpdateCount: number;
      };
    } = {
      state: {
        status: "success",
        dataUpdateCount: 1,
        errorUpdateCount: 0,
      },
    };

    const initial = refetchInterval(query);
    expect(initial).toBe(270_000);
    // Repeated reads without state changes return the exact same delay so timers are not reset.
    expect(refetchInterval(query)).toBe(270_000);
    expect(refetchInterval(query)).toBe(270_000);

    // Consecutive failures back off exponentially (10m -> 20m -> 30m cap).
    query.state = { status: "error", dataUpdateCount: 1, errorUpdateCount: 1 };
    expect(refetchInterval(query)).toBe(600_000);
    expect(refetchInterval(query)).toBe(600_000);

    query.state = { status: "error", dataUpdateCount: 1, errorUpdateCount: 2 };
    expect(refetchInterval(query)).toBe(1_200_000);

    query.state = { status: "error", dataUpdateCount: 1, errorUpdateCount: 3 };
    expect(refetchInterval(query)).toBe(1_800_000);

    // Success resets consecutive failures back to steady-state 5m +/- 20%.
    query.state = { status: "success", dataUpdateCount: 2, errorUpdateCount: 3 };
    expect(refetchInterval(query)).toBe(330_000);
  });
});

describe("org feature hooks avoid 60s background GET /v1/org polling and stay responsive to changes", () => {
  let root: Root | null = null;
  let queryClient: QueryClientType;
  let context: AutomationsDenContext;
  let orgFeatures: Record<string, boolean>;
  let getOrgFeaturesSpy: ReturnType<typeof spyOn>;
  const orgId = "org_poll_test";

  beforeEach(() => {
    focusManager.setFocused(true);
    orgFeatures = {
      sampleFeature: false,
      automationSharing: false,
      automationArchiveRestore: false,
      personalAgents: false,
    };
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const client = createDenClient({ baseUrl: "https://den.example.test", token: "test-token" });
    getOrgFeaturesSpy = spyOn(client, "getOrgFeatures").mockImplementation(async () => ({ ...orgFeatures }));
    context = { client, organizationId: orgId, ready: true, queryRoot: ["den", "automations", orgId] };
    spyOn(automations, "useAutomationsDenContext").mockImplementation(() => context);
  });

  afterEach(async () => {
    if (root) await act(async () => root?.unmount());
    root = null;
    queryClient.clear();
    document.body.innerHTML = "";
    focusManager.setFocused(true);
    mock.restore();
  });

  afterAll(async () => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
    if (ownedDom) await GlobalRegistrator.unregister();
  });

  test("useOrgFeature, automation feature hooks, and standing chat feature disable background polling and use jittered 5m intervals", async () => {
    const scope: AgentScope = {
      denBaseUrl: "https://den.example.test",
      organizationId: orgId,
      principal: "user_1",
    };

    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);

    function Harness() {
      const sample = useOrgFeature("sampleFeature");
      const sharing = automations.useAutomationSharingEnabled(context);
      const archive = automations.useAutomationArchiveRestoreEnabled(context);
      const standing = useStandingChatFeature(scope, context.client);
      return <div data-sample={sample} data-sharing={sharing} data-archive={archive} data-standing={standing} />;
    }

    await act(async () => {
      root?.render(<QueryClientProvider client={queryClient}><Harness /></QueryClientProvider>);
      await Promise.resolve();
    });

    await waitFor(() => getOrgFeaturesSpy.mock.calls.length >= 2);
    await act(async () => {
      await Promise.resolve();
    });

    const orgQuery = queryClient.getQueryCache().find({ queryKey: ["den", "org-features", orgId] });
    const agentQuery = queryClient.getQueryCache().find({ queryKey: agentFeatureSnapshotKey(scope) });
    expect(orgQuery).toBeDefined();
    expect(agentQuery).toBeDefined();

    for (const query of [orgQuery, agentQuery]) {
      if (!query) throw new Error("Expected query to exist in cache");
      for (const observer of query.observers) {
        expect(observer.options.refetchIntervalInBackground).toBe(false);
        expect(typeof observer.options.refetchInterval).toBe("function");
        const interval = typeof observer.options.refetchInterval === "function"
          ? observer.options.refetchInterval(query)
          : observer.options.refetchInterval;
        if (typeof interval !== "number") throw new Error("Expected numeric refetchInterval");
        expect(interval).toBeGreaterThanOrEqual(240_000);
        expect(interval).toBeLessThanOrEqual(360_000);
        expect(interval).not.toBe(60_000);
      }
    }
  });

  test("background windows do not trigger periodic GET /v1/org refetches", async () => {
    const intervals: Array<{ callback: () => void; delay: number }> = [];
    const defaultProvider = {
      setTimeout: (callback: () => void, delay?: number) => globalThis.setTimeout(callback, delay),
      clearTimeout: (id: ReturnType<typeof globalThis.setTimeout> | undefined) => globalThis.clearTimeout(id),
      setInterval: (callback: () => void, delay?: number) => globalThis.setInterval(callback, delay),
      clearInterval: (id: ReturnType<typeof globalThis.setInterval> | undefined) => globalThis.clearInterval(id),
    };
    timeoutManager.setTimeoutProvider({
      ...defaultProvider,
      setInterval: (callback, delay) => {
        intervals.push({ callback, delay: delay ?? 0 });
        return intervals.length;
      },
      clearInterval: () => {},
    });

    try {
      focusManager.setFocused(false);
      const host = document.createElement("div");
      document.body.append(host);
      root = createRoot(host);

      function Harness() {
        const sample = useOrgFeature("sampleFeature");
        return <div data-sample={sample} />;
      }

      await act(async () => {
        root?.render(<QueryClientProvider client={queryClient}><Harness /></QueryClientProvider>);
        await Promise.resolve();
      });
      await waitFor(() => getOrgFeaturesSpy.mock.calls.length === 1);
      await act(async () => {
        await Promise.resolve();
      });
      expect(intervals.length).toBeGreaterThan(0);
      expect(intervals.every((entry) => entry.delay >= 240_000 && entry.delay <= 360_000)).toBe(true);

      // Firing the scheduled interval while unfocused must not issue background GET /v1/org requests.
      await act(async () => {
        for (const entry of intervals) entry.callback();
        await Promise.resolve();
      });
      expect(getOrgFeaturesSpy.mock.calls.length).toBe(1);

      // Returning to foreground and firing the interval triggers the normal foreground refresh.
      focusManager.setFocused(true);
      await act(async () => {
        intervals[0]?.callback();
        await Promise.resolve();
      });
      await waitFor(() => getOrgFeaturesSpy.mock.calls.length === 2);
      await act(async () => {
        await Promise.resolve();
      });
    } finally {
      timeoutManager.setTimeoutProvider(defaultProvider);
    }
  });

  test("CLOUD_INVENTORY_CHANGED_EVENT and org switches immediately refresh toggled features", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);

    function Harness() {
      const sample = useOrgFeature("sampleFeature");
      const sharing = automations.useAutomationSharingEnabled(context);
      return <div data-sample={sample} data-sharing={sharing} />;
    }

    await act(async () => {
      root?.render(<QueryClientProvider client={queryClient}><Harness /></QueryClientProvider>);
    });
    await waitFor(() => getOrgFeaturesSpy.mock.calls.length === 1);
    const node = host.firstElementChild;
    expect(node?.getAttribute("data-sample")).toBe("false");
    expect(node?.getAttribute("data-sharing")).toBe("false");

    // Admin toggles feature flags on; inventory change event invalidates immediately without waiting 5 minutes.
    orgFeatures = { sampleFeature: true, automationSharing: true };
    await act(async () => {
      window.dispatchEvent(new Event(CLOUD_INVENTORY_CHANGED_EVENT));
    });
    await waitFor(() => node?.getAttribute("data-sample") === "true" && node?.getAttribute("data-sharing") === "true");
    expect(getOrgFeaturesSpy.mock.calls.length).toBe(2);

    // Unrelated settings update for the same scope does not trigger another fetch.
    const unchangedSettings = readDenSettings();
    await act(async () => {
      dispatchDenSettingsChanged({ settings: unchangedSettings });
    });
    expect(getOrgFeaturesSpy.mock.calls.length).toBe(2);

    // Switching active org or updating the session invalidates immediately and picks up updated flags.
    orgFeatures = { sampleFeature: false, automationSharing: true };
    await act(async () => {
      dispatchDenSettingsChanged({
        settings: {
          ...unchangedSettings,
          baseUrl: "https://den.example.test",
          activeOrgId: "org_switched",
          authToken: "test-token",
        },
      });
    });
    await waitFor(() => node?.getAttribute("data-sample") === "false");
    expect(getOrgFeaturesSpy.mock.calls.length).toBe(3);

    orgFeatures = { sampleFeature: true, automationSharing: false };
    await act(async () => {
      dispatchDenSessionUpdated({ status: "success" });
    });
    await waitFor(() => node?.getAttribute("data-sample") === "true" && node?.getAttribute("data-sharing") === "false");
    expect(getOrgFeaturesSpy.mock.calls.length).toBe(4);
  });

  test("unsubscribing is idempotent and removes window invalidation listeners cleanly", () => {
    const target = new EventTarget();
    const invalidateSpy = spyOn(queryClient, "invalidateQueries").mockResolvedValue();
    const stopA = subscribeOrgFeatureInvalidation(queryClient, ["den", "org-features"], target);
    const stopB = subscribeOrgFeatureInvalidation(queryClient, ["den", "org-features"], target);

    target.dispatchEvent(new Event(CLOUD_INVENTORY_CHANGED_EVENT));
    expect(invalidateSpy).toHaveBeenCalledTimes(1);

    // Calling stopA twice must not decrement stopB's active reference count.
    stopA();
    stopA();
    target.dispatchEvent(new Event(CLOUD_INVENTORY_CHANGED_EVENT));
    expect(invalidateSpy).toHaveBeenCalledTimes(2);

    stopB();
    stopB();
    target.dispatchEvent(new Event(CLOUD_INVENTORY_CHANGED_EVENT));
    expect(invalidateSpy).toHaveBeenCalledTimes(2);
  });
});
