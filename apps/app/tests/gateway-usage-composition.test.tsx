import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router";
import { compose, createPartHost, partDefinitions, PublicParts, type UI } from "@openwork/ui/modules";
import type { GatewayUsageStatus } from "@openwork/types/den/gateway-usage-limits";
import type { GatewayMemberUsageResponse } from "@openwork/types/den/gateway-member-usage";
import { DenAuthContext, type DenAuthStore } from "../src/react-app/kernel/den-auth-context";
import { inspectPresentation } from "../src/react-app/kernel/modules/presentation";

const ownDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
if (ownDom) GlobalRegistrator.register({ url: "http://localhost/", width: 390 });
const { createRoot } = await import("react-dom/client");
const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
const { TooltipProvider } = await import("../src/components/ui/tooltip");
const { writeDenSettings } = await import("../src/app/lib/den");
const { GatewayUsageSettingsView, GatewayUsageNotice } = await import("../src/react-app/domains/cloud/gateway-usage-panel");
const { ShellConfigProvider } = await import("../src/react-app/shell/shell-config");
const policy = await import("../src/react-app/domains/cloud/desktop-config-provider");
const { AccountStatusMenu } = await import("../src/react-app/domains/session/sidebar/account-status-menu");
const org = "private-org";
const settings = { baseUrl: "https://private-app.example.invalid", activeOrgId: org, authToken: "private-token" };
const viewer: DenAuthStore = {
  isSignedIn: true, status: "signed_in", error: null, refresh: async () => {},
  verifiedIdentity: { principalId: "private-user", organizationId: org },
  user: { id: "private-user", email: "private-user@example.invalid", name: null },
};
const signedOut: DenAuthStore = { ...viewer, isSignedIn: false, status: "signed_out", user: null, verifiedIdentity: null };
const status: GatewayUsageStatus = {
  organizationId: org, memberId: "private-member", state: "blocked", serverTime: "2026-11-02T08:00:00Z",
  coverage: { complete: true, unpricedRequests: 0 },
  externalBudgets: [{
    providerId: "private-external", providerName: "private-service", mode: "delegated", providerKind: "truefoundry",
    portalUrl: "https://private.example.invalid/portal",
  }],
  buckets: [{
    id: "private-bucket", timeframe: "day", policyId: "private-policy", policyName: "private-plan",
    baseAllowanceMicroUsd: 40_000_000, allowanceMicroUsd: 40_000_000, usedMicroUsd: 40_000_000, remainingMicroUsd: 0,
    extensionMicroUsd: 0, resetAt: "2026-11-03T05:00:00Z", hardLimit: true,
    allowRequestReset: true, canRequestReset: true, resetRequestStatus: null,
  }],
};
function report(model: string): GatewayMemberUsageResponse {
  return {
    usage: {
      groupBy: "model", days: 30, from: "2026-10-04", to: "2026-11-02", timezone: "UTC",
      requestCount: 2, totalTokens: 17598, unreportedRequests: 0, totalCostMicroUsd: 9_750_000, unpricedRequests: 1,
      series: [{ id: "private-series", label: model }], filterOptions: [],
      daily: [{ date: "2026-11-02", totalTokens: 17598, values: { "private-series": 17598 },
        totalCostMicroUsd: 9_750_000, costValues: { "private-series": 9_750_000 } }],
    },
    tokenMix: [],
    models: [{ id: "private-id", seriesId: "private-series", name: model, price: null,
      providerId: "private-provider", providerName: "private-provider-name", upstreamModelId: "private-model" }],
  };
}

const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
let container: HTMLElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;
let environment: { host: ReturnType<typeof createPartHost> };
let restore: () => void;
let memberResponse: () => Response | Promise<Response>;
let limitsResponse: () => Response;
let sendResponse: () => Response | Promise<Response>;
let role: "member" | "admin";
const calls: string[] = [];
const posts: object[] = [];
const opened: string[] = [];
const observed: object[] = [];
const observe = [{ id: "observe", render(props: object) { observed.push(props); return null; } }];

beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const prior = Object.entries(localStorage);
  writeDenSettings(settings, { persistBootstrap: false });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  environment = { host: createPartHost() };
  calls.length = posts.length = opened.length = observed.length = 0;
  memberResponse = () => Response.json(report("private-first"));
  limitsResponse = () => Response.json(status);
  sendResponse = () => new Response(null, { status: 403 });
  role = "member";
  const transport = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (...[request, init]: Parameters<typeof fetch>) => {
    const url = new URL(String(request));
    const headers = new Headers(init?.headers);
    const path = url.pathname.replace(/^\/api\/den/, "") + url.search;
    calls.push(path);
    if (path === "/v1/me/orgs") return Response.json({ orgs: [{ id: org, name: "private-team", slug: "private-slug", role }] });
    if (headers.get("x-openwork-org-id") !== org) return new Response(null, { status: 403 });
    if (path === "/v1/gateway/usage-limits/me") return limitsResponse();
    if (path === "/v1/gateway/usage/me?days=30") return memberResponse();
    if (path === "/v1/gateway/usage-limit-reset-requests" && init?.method === "POST") {
      posts.push({ token: headers.get("authorization"), ...JSON.parse(String(init.body)) });
      return sendResponse();
    }
    throw new Error("Unexpected test request");
  }, { preconnect: () => {} }));
  restore = () => {
    transport.mockRestore();
    localStorage.clear();
    for (const [key, value] of prior) localStorage.setItem(key, value);
  };
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  client.clear();
  restore();
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
});
afterAll(async () => { if (ownDom) await GlobalRegistrator.unregister(); });

function plan(ui: UI, disabled: string[] = []) {
  const app = { id: "usage", name: "Usage", version: "1" };
  return compose({ ...app, sources: [{
    ...app, entry: "client.tsx", permissions: [], digest: "test", files: [], features: {}, exports: ui,
  }] }, { app, workspaceId: "fixture", recording: false }, { disabled });
}
async function edit(ui: UI, disabled: string[] = []) {
  const result = plan(ui, disabled);
  expect(result.report.features.every(feature => !feature.error)).toBe(true);
  await act(async () => environment.host.commit(result.parts));
  return result.report;
}
function Route() {
  return <output>{useLocation().pathname}</output>;
}
const view = <GatewayUsageSettingsView onOpenAccount={() => {}} />;
async function mount(body: ReactNode = view, auth = viewer) {
  await act(async () => root.render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <DenAuthContext.Provider value={auth}>
          <PlatformProvider value={{ ...createDefaultPlatform(), openLink: url => opened.push(url) }}>
            <TooltipProvider>
              <PublicParts environment={environment}>{body}<Route /></PublicParts>
            </TooltipProvider>
          </PlatformProvider>
        </DenAuthContext.Provider>
      </QueryClientProvider>
    </MemoryRouter>,
  ));
}
async function until(condition: () => boolean) {
  for (let i = 0; i < 50 && !condition(); i++) await act(async () => { await Bun.sleep(5); });
  expect(condition()).toBe(true);
}
function get<T extends HTMLElement = HTMLElement>(selector: string) {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error("Missing " + selector);
  return node;
}
function button(prefix: string) {
  const node = [...document.querySelectorAll("button")].find(item => item.textContent?.startsWith(prefix));
  if (!node) throw new Error("Missing " + prefix);
  return node;
}
const click = (node: HTMLElement) => act(async () => { node.click(); await Bun.sleep(5); });
async function enter(value: string) {
  const field = get<HTMLTextAreaElement>("textarea");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return field;
}

test("member usage changes headings, glyphs and additions independently while spend and credentials stay private", async () => {
  await mount();
  await until(() => !!container.querySelector('[data-testid="gateway-member-usage-model"]') && !!container.querySelector("details"));
  const original = container.innerHTML;
  const details = get<HTMLDetailsElement>("details");
  details.open = true;
  const changes: UI = { settings: { usage: {
    member: {
      label: "My activity", model: { after: observe }, metric: { after: [{ id: "unit", render: ({ metric }) => metric === "tokens" ? <small>Measured</small> : null }] },
      openWeb: { label: "Open report", after: observe },
    },
    catalog: { label: "Available models", item: { after: observe } },
    external: { provider: { after: observe } },
    limits: { row: { after: observe }, progress: { after: observe } },
    details: { label: "How usage is counted", icon: () => <i data-test="chevron" /> },
  } } };
  const resolved = await edit(changes);
  expect(get('[aria-label="My activity"] h2').textContent).toBe("My activity");
  expect(get('[aria-label="Available models"] h2').textContent).toBe("Available models");
  expect(get("details")).toBe(details);
  expect(details.open).toBe(true);
  expect(get("summary").textContent).toBe("How usage is counted");
  expect(get('summary [data-test="chevron"]')).toBeTruthy();
  expect(container.textContent).toContain("Partial spend");
  expect(container.textContent).toContain("$9.75");
  expect(container.textContent).toContain("Measured");
  expect(environment.host.count("settings.usage.member.metric")).toBe(4);
  expect(get('[data-testid="gateway-member-usage-metrics"]').children).toHaveLength(4);
  expect(observed.length).toBeGreaterThanOrEqual(5);
  expect(observed.every(props => Object.keys(props).every(key => key === "label"))).toBe(true);
  expect(JSON.stringify([observed, inspectPresentation(resolved.tree, environment.host)])).not.toMatch(/private-|17598|9\.75|40\.00/);
  await click(button("private-service"));
  await click(button("Open report"));
  expect(opened).toEqual(["https://private.example.invalid/portal", settings.baseUrl + "/dashboard/my-usage"]);
  const unit = resolved.items.find(item => item.target === "settings.usage.member.metric");
  if (!unit) throw new Error("Missing metric addition");
  await edit(changes, [unit.id]);
  expect(container.textContent).not.toContain("Measured");
  expect(get("summary").textContent).toBe("How usage is counted");
  details.open = false;
  await edit({});
  expect(container.innerHTML).toBe(original);
  expect(calls.sort()).toEqual(["/v1/gateway/usage-limits/me", "/v1/gateway/usage/me?days=30"]);
});

test("a wrong-organization limit response cannot mount quota actions and a missing member route contributes nothing", async () => {
  limitsResponse = () => Response.json({ ...status, organizationId: "another-org" });
  memberResponse = () => new Response(null, { status: 404 });
  await mount();
  await until(() => !!container.querySelector('[role="alert"]'));
  await edit({ settings: { usage: {
    retry: { label: "Check limits" },
    member: { after: observe },
    request: { ask: { after: observe } },
    limits: { label: "Current allowance" },
  } } });
  expect(observed).toEqual([]);
  expect(container.textContent).not.toContain("private-");
  expect(environment.host.count("settings.usage.limits.row")).toBe(0);
  expect(environment.host.count("settings.usage.member")).toBe(0);
  limitsResponse = () => Response.json({ ...status, externalBudgets: [], buckets: [], state: "unlimited" });
  await click(button("Check limits"));
  await until(() => !!container.querySelector('[aria-label="Current allowance"]'));
  expect(container.textContent).toContain("No limit");
  expect(environment.host.count("settings.usage.request.ask")).toBe(0);
  expect(observed).toEqual([]);
});

test("only native Send request can submit a validated reason, with focus, error and pending state retained", async () => {
  const response = Promise.withResolvers<Response>();
  sendResponse = () => response.promise;
  await mount();
  await until(() => !!container.querySelector('[aria-label="More usage"]'));
  await click(button("Ask for"));
  const field = await enter("   ");
  const send = button("Send request");
  expect(send.disabled).toBe(true);
  await enter("  private-reason  ");
  field.focus();
  const result = await edit({ settings: { usage: { request: {
    reason: { label: "Reason for increase", after: [{ id: "guide", render: () => <button>Guide</button> }] },
    form: { before: observe }, send: { after: observe }, cancel: { label: "Back" },
  } } } });
  expect(document.activeElement).toBe(field);
  expect(get<HTMLLabelElement>("label").htmlFor).toBe(field.id);
  expect(field.value).toBe("  private-reason  ");
  expect(get("label").textContent).toBe("Reason for increase");
  expect(button("Send request")).toBe(send);
  expect(JSON.stringify([observed, inspectPresentation(result.tree, environment.host)])).not.toContain("private-");
  await click(button("Guide"));
  expect(posts).toHaveLength(0);
  await click(send);
  await until(() => send.disabled && field.disabled);
  expect(button("Back").disabled).toBe(true);
  await click(send);
  expect(posts).toEqual([{ token: "Bearer private-token", bucketId: "private-bucket", reason: "private-reason" }]);
  await act(async () => { response.resolve(new Response(null, { status: 403 })); await Bun.sleep(5); });
  await until(() => !!container.querySelector('[role="alert"]'));
  await edit({});
  expect(get("textarea")).toBe(field);
  expect(field.value).toBe("  private-reason  ");
  await click(button("Cancel"));
  expect(container.querySelector("textarea")).toBeNull();
});

test("a signed-out or mismatched organization has no usage data and a late report cannot cross a member switch", async () => {
  const previous = Promise.withResolvers<Response>();
  memberResponse = () => previous.promise;
  await mount(view, signedOut);
  await mount(view, { ...viewer, verifiedIdentity: { principalId: "private-user", organizationId: "other" } });
  expect(calls).toEqual([]);
  expect(environment.host.count("settings.usage.member")).toBe(0);
  expect(button("Open Account")).toBeTruthy();
  await mount();
  await until(() => !!container.querySelector('[aria-label="More usage"]'));
  await click(button("Ask for"));
  await enter("private-old-draft");
  memberResponse = () => Response.json(report("private-second"));
  await act(async () => writeDenSettings({ ...settings, authToken: "private-next" }, { persistBootstrap: false }));
  await mount(view, {
    ...viewer, verifiedIdentity: { principalId: "private-next", organizationId: org },
    user: { id: "private-next", email: "private-next@example.invalid", name: null },
  });
  await until(() => Boolean(container.textContent?.includes("private-second")));
  await act(async () => { previous.resolve(Response.json(report("private-first"))); await Bun.sleep(5); });
  expect(container.textContent).not.toContain("private-first");
  expect(container.querySelector("textarea")).toBeNull();
  await click(button("Ask for"));
  expect(get<HTMLTextAreaElement>("textarea").value).toBe("");
  await mount(view, signedOut);
  expect(container.innerHTML).not.toContain("private-");
  expect(posts).toHaveLength(0);
});

test("composer customization preserves the saved draft, stale guard, admin gate and one native retry", async () => {
  const retry = mock(() => {});
  const notice = (stale: boolean) => <GatewayUsageNotice state="blocked" status={status} stale={stale}
    providerName="private-provider" sessionId="private-session" messageSaved onRetry={retry} />;
  await mount(notice(true));
  await until(() => !client.isFetching());
  const ask = button("Ask for");
  expect(ask.disabled).toBe(true);
  const resolved = await edit({ composer: { usage: {
    seeUsage: {
      label: "Usage report",
      render: ({ label, invoke }) => <button type="button" onClick={invoke}>{label}</button>,
    },
    ask: { after: observe },
    saved: { icon: () => <i data-test="saved" /> },
    raiseBudget: { label: "Change allowance" },
    retry: { label: "Try task again", title: "Retry saved task" },
  } } });
  expect(get('[data-test="saved"]')).toBeTruthy();
  expect(container.textContent).toContain("Your message is saved");
  expect(container.textContent).not.toContain("Change allowance");
  expect(observed).toContainEqual({ disabled: true });
  expect(JSON.stringify([observed, inspectPresentation(resolved.tree, environment.host)])).not.toContain("private-");
  await click(ask);
  expect(container.querySelector("textarea")).toBeNull();
  expect(document.querySelectorAll('[data-testid="session-error-resume"]')).toHaveLength(1);
  await click(get('[aria-label="Retry saved task"]'));
  expect(retry).toHaveBeenCalledTimes(1);
  await click(button("Usage report"));
  expect(get("output").textContent).toBe("/settings/usage");
  await edit({});
  expect(button("See usage")).toBeTruthy();
  expect(get('[aria-label="Retry task"]')).toBeTruthy();
  await mount(notice(false));
  expect(button("Ask for").disabled).toBe(false);
  role = "admin";
  await act(async () => { await client.invalidateQueries({ queryKey: ["usage-limit-role"] }); });
  await until(() => Boolean(container.textContent?.includes("Raise budget")));
  expect(environment.host.count("composer.usage.ask")).toBe(0);
  expect(posts).toHaveLength(0);
});

function accountMenu(directSignIn = false) {
  return (
    <ShellConfigProvider>
      <AccountStatusMenu clientConnected openworkServerStatus="connected" developerMode={false} showConnectionStatus
        directSignIn={directSignIn} providerConnectedIds={["openwork"]} mcpConnectedCount={0}
        openWorkConnectState={{ status: "failed", issue: null, attempt: 1, maxAttempts: 1 }} />
    </ShellConfigProvider>
  );
}

test("menu contributions preserve Base UI trigger, account permission gates and native usage navigation", async () => {
  const restrictions = spyOn(policy, "useOrgRestrictions").mockReturnValue({});
  const blocked = spyOn(policy, "useDesktopRestriction").mockReturnValue(false);
  try {
    await mount(accountMenu());
    const trigger = get('[aria-label="Account menu"]');
    await edit({ sidebar: { account: {
      menu: { label: "Open account", icon: () => <i data-test="account" /> },
      diagnostics: { label: "Check connection" },
      settings: { label: "Workspace configuration" },
      signOut: { after: [{ id: "unexpected", render: () => <i data-test="unexpected" /> }] },
      usage: { label: "My limits", icon: () => <i data-test="usage" />, limit: { after: observe }, external: { after: observe } },
    } } });
    expect(get('[aria-label="Open account"]')).toBe(trigger);
    await click(trigger);
    await until(() => !!document.querySelector('[data-testid="gateway-usage-menu-default"]'));
    const item = get('[data-testid="gateway-usage-menu-item"]');
    expect(item.getAttribute("role")).toBe("menuitem");
    expect(item.textContent).toContain("My limits");
    expect(item.textContent).toContain("0% left");
    expect(item.querySelector('[data-test="usage"]')).toBeTruthy();
    expect(observed).toContainEqual({});
    expect(JSON.stringify(observed)).not.toContain("private-");
    expect(get('[role="menu"]').textContent).toContain("Check connection");
    expect(get('[role="menu"]').textContent).toContain("Workspace configuration");
    expect(document.querySelector('[data-test="unexpected"]')).toBeNull();
    expect(environment.host.inactive("sidebar.account.signOut")).toBe(1);
    blocked.mockReturnValue(true);
    await mount(accountMenu());
    expect(environment.host.count("sidebar.account.diagnostics")).toBe(0);
    expect(environment.host.inactive("sidebar.account.settings")).toBe(1);
    expect(get('[role="menu"]').textContent).not.toContain("Workspace configuration");
    await click(item);
    expect(get("output").textContent).toBe("/settings/usage");
    await edit({});
    expect(get('[aria-label="Account menu"]')).toBe(trigger);
  } finally {
    restrictions.mockRestore();
    blocked.mockRestore();
  }
});

test.each([true, false])("signed-out manual sign-in stays native with direct mode %p", async direct => {
  const restrictions = spyOn(policy, "useOrgRestrictions").mockReturnValue({});
  const blocked = spyOn(policy, "useDesktopRestriction").mockReturnValue(false);
  try {
    await mount(accountMenu(direct), signedOut);
    const result = await edit({ sidebar: { account: {
      usage: { after: observe },
      signIn: { before: observe },
      manual: { panel: { before: observe }, code: { after: observe }, submit: { before: observe } },
    } } });
    await click(get('[aria-label="Account menu"]'));
    const toggle = get('[aria-controls="account-manual-auth-panel"]');
    await click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const input = get<HTMLInputElement>("#account-manual-auth-panel input");
    const submit = get<HTMLButtonElement>("#account-manual-auth-panel button");
    expect(submit.disabled).toBe(true);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "private-sign-in-code");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(submit.disabled).toBe(false);
    expect(observed).toEqual([]);
    expect(environment.host.count("sidebar.account.usage")).toBe(0);
    expect(environment.host.inactive("sidebar.account.manual.code")).toBe(1);
    expect(JSON.stringify(inspectPresentation(result.tree, environment.host))).not.toContain("private-");
    await edit({});
    expect(get("#account-manual-auth-panel input")).toBe(input);
    expect(input.value).toBe("private-sign-in-code");
    expect(calls).toEqual([]);
  } finally {
    restrictions.mockRestore();
    blocked.mockRestore();
  }
});

test("a module cannot replace, hide or rebind protected account and quota controls", () => {
  for (const path of [
    "settings.usage.external.provider", "settings.usage.request.form", "settings.usage.request.send",
    "settings.usage.request.ask", "composer.usage.raiseBudget", "composer.usage.retry", "composer.usage.locked",
    "sidebar.account.manual.code", "sidebar.account.signOut",
  ] as const) {
    const definition = partDefinitions[path];
    expect(definition.preserve).toBe(true);
    expect(definition.fields).not.toContain("action");
    expect(definition.fields).not.toContain("visible");
  }
  for (const key of ["visible", "invoke", "action", "render", "wrap", "disabled", "label"]) {
    const invalid = { [key]: key === "visible" || key === "disabled" ? false : key === "label" ? "Continue" : () => null };
    const rejected = plan({ settings: { usage: { request: { send: invalid } } } });
    expect(rejected.report.features[0].error).toBeDefined();
    expect(rejected.parts.size).toBe(0);
  }
});
