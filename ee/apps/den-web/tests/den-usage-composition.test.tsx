import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { compose, type ClientApp, type UI } from "@openwork/ui/modules";
import { act, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DashboardParts } from "../app/(den)/dashboard/_providers/dashboard-parts";
import type { useOrgDashboard } from "../app/(den)/dashboard/_providers/org-dashboard-provider";

const ownsDom = !GlobalRegistrator.isRegistered;
const actMode = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
beforeAll(() => {
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/dashboard" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actMode);
  if (ownsDom) await GlobalRegistrator.unregister();
});

const pin = { organization: "sample", digest: "approved", app: "desk" };
const session = {
  enabled: true, changing: false, activeOrg: pin.organization, organization: pin.organization,
  user: "user", member: { id: "member", userId: "user" },
};

function usageApp(usage: NonNullable<UI["dashboard"]>["usage"]): ClientApp {
  return {
    id: pin.app, version: "1.0.0", name: "Desk", sources: [{
      id: "reports", name: "Reports", version: "1.0.0", digest: "example", entry: "reports.ts", files: [], permissions: [],
      features: { metrics: { ui: { dashboard: { usage } } } },
    }],
  };
}

function fixture(usage: NonNullable<UI["dashboard"]>["usage"]) {
  const cache = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  cache.setQueryData(["dashboard-ui", pin.digest, pin.app, pin.organization, session.member.id, session.user], usageApp(usage));
  const render = (children: ReactNode, enabled = true) => (
    <QueryClientProvider client={cache}>
      <DashboardParts pin={pin} session={{ ...session, enabled }}>{children}</DashboardParts>
    </QueryClientProvider>
  );
  return { cache, render };
}

function org(allowed: boolean) {
  return {
    orgId: pin.organization, activeOrg: { id: pin.organization, slug: "private-slug" },
    orgContext: {
      organization: { id: pin.organization }, deploymentCapabilities: { deployment: "cloud" },
      currentMember: { id: session.member.id, role: "member", isOwner: false, permissions: allowed ? ["usage_analytics.view"] : [] },
      capabilities: { workbot: true, workflows: true }, entitlements: { analytics: true },
    },
  } as ReturnType<typeof useOrgDashboard>;
}

test("Gateway metrics stay native and retain selection on revocation, without exposing the spend or series", async () => {
  const { createRoot } = await import("react-dom/client");
  const { GatewayUsageSection } = await import("../app/(den)/dashboard/_components/gateway-usage-section");
  const samples: object[] = [];
  const { cache, render } = fixture({
    gateway: {
      heading: { label: "Metering" }, group: { label: "Break down by" }, cost: { label: "Spend" },
      tokens: { label: "Token usage" }, filter: { label: "Narrow", icon: () => <i data-filter-mark /> },
      chart: { after: [{ id: "annotation", render: (props) => { samples.push(props); return <small>{props.metric}</small>; } }] },
    },
    costGuide: { label: "About estimates" },
  });
  cache.setQueryData(["gateway-usage", pin.organization, "model", [], null], {
    groupBy: "model", days: 1, from: "2026-01-01", to: "2026-01-01", timezone: "UTC",
    totalTokens: 7321, totalCostMicroUsd: 12_340_000, unpricedRequests: 1, unreportedRequests: 0,
    filterOptions: [{ id: "private-id", label: "Private connection" }],
    series: [{ id: "private-series", label: "Private model" }],
    daily: [{ date: "2026-01-01", totalTokens: 7321, totalCostMicroUsd: 12_340_000,
      values: { "private-series": 7321 }, costValues: { "private-series": 12_340_000 } }],
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let submitted = 0;
  const draw = async (enabled: boolean) => act(async () => {
    root.render(render(<form onSubmit={(event) => { event.preventDefault(); submitted++; }}>
      <GatewayUsageSection orgId={pin.organization} />
    </form>, enabled));
  });
  try {
    await draw(true);
    expect(container.querySelector("h2")?.textContent).toBe("Metering");
    expect(container.querySelector('[aria-label="Break down by"]')?.textContent).toContain("Model");
    const filter = container.querySelector<HTMLButtonElement>('[aria-label="Narrow by providers, all included"]');
    expect(filter?.querySelector("[data-filter-mark]")).toBeTruthy();
    expect(filter?.type).toBe("button");
    expect(container.querySelector('[aria-pressed="true"]')?.textContent).toBe("Spend");
    expect(container.querySelector("a")?.textContent).toBe("About estimates");
    expect(container.textContent).toContain("$12.34");
    expect(container.textContent).toContain("Partial");
    expect(container.textContent).toContain("Private model");
    expect(samples.at(-1)).toEqual({ metric: "cost", group: "model" });
    const tokens = container.querySelector<HTMLButtonElement>('[aria-pressed="false"]');
    expect(tokens?.type).toBe("button");
    await act(async () => tokens?.click());
    expect(submitted).toBe(0);
    expect(samples.at(-1)).toEqual({ metric: "tokens", group: "model" });
    expect(container.querySelector('[aria-pressed="true"]')?.textContent).toBe("Token usage");
    expect(container.querySelector("small")?.textContent).toBe("tokens");
    await draw(false);
    expect(container.querySelector("h2")?.textContent).toBe("Usage");
    expect(container.querySelector('[aria-pressed="true"]')).toBe(tokens);
    expect(tokens?.textContent).toBe("Tokens");
    expect(container.querySelector("small")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    cache.clear();
  }
});

test("analytics labels track native chart accessibility and navigation stays gated by the host", async () => {
  const dashboard = await import("../app/(den)/dashboard/_providers/org-dashboard-provider");
  const { AnalyticsScreen } = await import("../app/(den)/dashboard/_features/analytics/analytics-screen");
  const { AnalyticsPageHeader } = await import("../app/(den)/dashboard/_features/analytics/analytics-layout");
  const context = spyOn(dashboard, "useOrgDashboard").mockReturnValue(org(true));
  const fields: object[] = [];
  const { cache, render } = fixture({
    analytics: {
      heading: { label: "Reports" }, navigation: { library: { label: "Catalog" }, workbot: { label: "Automation" } },
      project: { label: "Project scope" }, interval: { label: "Resolution" },
      users: { title: "Participants", before: [{ id: "interval", render: (props) => { fields.push(props); return null; } }] },
      statHeading: { render: ({ heading, native }) => heading === "OpenWork users" ? <b>Members</b> : native },
    },
  });
  cache.setQueryData(["telemetry", pin.organization, "analytics", "project", "all"], {
    members: 15, activeMembers30d: 7, sessions30d: 8, tasksCompleted30d: 2, tasksFailed30d: 0, weekly: [],
    daily: [{ day: "2026-01-01", activeMembers: 7, sessions: 8, tasksCompleted: 2, tasksFailed: 0 }],
    models: { usage30d: [], selection30d: { default: 0, manual: 0 } },
  });
  try {
    const html = renderToStaticMarkup(render(<AnalyticsScreen />));
    expect(html).toContain("Reports");
    expect(html).toContain("Catalog");
    expect(html).toContain("Automation");
    expect(html).toContain('aria-label="Project scope analytics filter"');
    expect(html).toContain('aria-label="Resolution"');
    expect(html).toContain('aria-label="Participants"');
    expect(html).toContain("<caption>Participants</caption>");
    expect(html).toContain("<b>Members</b>");
    expect(html).toContain("Sessions per day");
    expect(fields).toEqual([{ title: "Participants", interval: "day" }]);
    context.mockReturnValue(org(false));
    const restricted = renderToStaticMarkup(render(<AnalyticsPageHeader active="adoption" title="Usage & adoption" />));
    expect(restricted).toContain('aria-current="page"');
    expect(restricted).not.toContain("Catalog");
    expect(restricted).not.toContain("Automation");
  } finally {
    context.mockRestore();
    cache.clear();
  }
});

test("personal search additions remain outside the native form and private loading text stays out of props", async () => {
  const dashboard = await import("../app/(den)/dashboard/_providers/org-dashboard-provider");
  const { AnalyticsErrorState, AnalyticsLoading } = await import("../app/(den)/dashboard/_features/analytics/analytics-layout");
  const { UsageRowsLoading } = await import("../app/(den)/dashboard/_features/library-usage/library-usage-detail");
  const { MyUsageScreen } = await import("../app/(den)/dashboard/_features/my-usage/my-usage-screen");
  const { ToolActivityHistory } = await import("../app/(den)/dashboard/_features/my-usage/tool-activity-history");
  const context = spyOn(dashboard, "useOrgDashboard").mockReturnValue(org(true));
  const fields: object[] = [];
  const { cache, render } = fixture({
    personal: { heading: { label: "My report" }, limits: { heading: { label: "Allowances" } },
      activity: { search: { placeholder: "Find a run", after: [{ id: "hint", render: () => <button type="button">Help</button> }] } } },
    library: { loading: { before: [{ id: "progress", render: (props) => { fields.push(props); return null; } }] } },
    analytics: { loading: { label: "Preparing report" }, retry: { label: "Reload" } },
  });
  try {
    const html = renderToStaticMarkup(render(<>
      <MyUsageScreen />
      <UsageRowsLoading label="Loading private member activity" />
      <AnalyticsLoading label="Loading analytics" />
      <AnalyticsErrorState title="Private error" onRetry={() => {}} retrying />
    </>));
    expect(html).toContain("My report");
    expect(html).toContain("Allowances");
    expect(html).toContain('placeholder="Find a run"');
    expect(html).toContain('</form><button type="button">Help</button>');
    expect(html).toContain('aria-label="Loading private member activity"');
    expect(html).toContain('aria-label="Preparing report"');
    expect(html).toContain("Trying again…");
    expect(fields).toEqual([{}]);
    const restored = renderToStaticMarkup(render(<ToolActivityHistory memberId="member" orgId={pin.organization} />, false));
    expect(restored).toContain('placeholder="Tool, status, or run reference"');
    expect(restored).not.toContain("Help");
  } finally {
    context.mockRestore();
    cache.clear();
  }
});

test("a runtime attempt to replace a protected chart or private control fails closed", () => {
  for (const patch of [
    { gateway: { chart: { render: () => null } } }, { analytics: { project: { visible: false } } },
    { personal: { activity: { search: { wrap: () => null } } } }, { library: { back: { action: () => {} } } },
  ]) {
    const usage = {};
    Object.assign(usage, patch);
    const app = usageApp(usage);
    const result = compose(app, { app, workspaceId: pin.organization, recording: false });
    expect(result.parts.size).toBe(0);
    expect(result.report.features[0]?.error).toBeTruthy();
  }
});
