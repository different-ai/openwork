import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { act } from "react";
import { installDashboardHost } from "../../../_lib/dashboard-host";
import { getOrgAccessFlags, parseOrgContextPayload } from "../../../_lib/den-org";
import { ORG_SCOPE_HEADER } from "../../../_lib/org-scope";
import { DenFlowProvider } from "../../../_providers/den-flow-provider";
import { OrgDashboardProvider } from "../../_providers/org-dashboard-provider";
import { ComputerRulesSection } from "./computer-rules-section";

const organization = { id: "test-org", name: "Test organization", slug: "test-org" };
const noop = () => undefined;
const settingsUrl = "https://den.example.test/dashboard/org-settings";

async function mountRules(t: TestContext, { terminalsUnavailable = false } = {}) {
  GlobalRegistrator.register({ url: settingsUrl });
  const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    assert.equal(String(input), "/api/runtime-config");
    return Response.json({});
  });
  const { createRoot } = await import("react-dom/client");
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const client = new QueryClient();
  const writes: unknown[] = [];
  let runCode = false;
  let nativeTerminals = false;
  const close = installDashboardHost({
    scopeKey: organization.id, organizationId: organization.id,
    location: () => new URL(settingsUrl),
    navigate: () => assert.fail("Computer rules should not navigate"),
    request: async (path, init) => {
      if (path === "/v1/me") return Response.json({}, { status: 401 });
      if (path === "/v1/org/remote-session-settings") return Response.json({ settings: { access: "off" }, canEdit: false });
      assert.equal(path, "/v1/org/computer-rules");
      assert.equal(new Headers(init.headers).get(ORG_SCOPE_HEADER), organization.id);
      if (init.method !== "GET") {
        assert.equal(init.method, "PATCH");
        const body = JSON.parse(String(init.body));
        writes.push(body);
        if (terminalsUnavailable && body.nativeTerminals !== undefined) {
          return Response.json({ error: "feature_disabled", feature: "computerTerminals" }, { status: 404 });
        }
        runCode = body.runCode ?? runCode;
        nativeTerminals = body.nativeTerminals ?? nativeTerminals;
      }
      // Den leaves nativeTerminals out when off.
      return Response.json({
        rules: { sessions: "off", runCode, requireSandboxOnPersonal: true, ...(nativeTerminals ? { nativeTerminals } : {}) },
        runCodeChosen: true,
      });
    },
  });
  t.after(async () => {
    await act(async () => root.unmount());
    client.clear();
    close();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
    await GlobalRegistrator.unregister();
  });

  async function render(computers: boolean, computerTerminals: boolean, isOwner = true) {
    const role = isOwner ? "owner" : "member";
    const context = parseOrgContextPayload({
      organization, currentMember: { id: "test-member", userId: "test-user", role, isOwner },
      features: { computers, computerTerminals },
    });
    assert.ok(context);
    const activeOrganization = {
      ...context.organization, role, orgMemberId: "test-member", membershipId: "test-member", memberCount: 1,
      planTier: null, isSandbox: false, isActive: true,
    };
    await act(async () => root.render(
      <AppRouterContext.Provider value={{ bfcacheId: "test", back: noop, forward: noop, refresh: noop, push: noop, replace: noop, prefetch: noop }}>
        <QueryClientProvider client={client}>
          <DenFlowProvider><OrgDashboardProvider fixed={{ context, organization: activeOrganization, refresh: async () => {}, previewName: noop }}>
            <ComputerRulesSection orgId={organization.id} canEdit={getOrgAccessFlags(role, isOwner).canManageSettings} />
          </OrgDashboardProvider></DenFlowProvider>
        </QueryClientProvider>
      </AppRouterContext.Provider>,
    ));
    await until(() => !!control("run-code"));
  }

  function control(rule: "run-code" | "native-terminals") {
    return container.querySelector<HTMLButtonElement>(`[data-testid="computer-rules-${rule}"]`);
  }

  return { render, control, writes, container };
}

async function until(predicate: () => boolean) {
  for (let tries = 0; !predicate() && tries < 50; tries++) {
    await act(async () => { await delay(10); });
  }
  assert.ok(predicate(), "Expected computer rules to update");
}

test("native terminals need both flags and their switch is read-only without settings permission", async (t) => {
  const { render, control, writes, container } = await mountRules(t);
  await render(true, false);
  assert.equal(control("native-terminals"), null);
  await render(false, true);
  assert.equal(control("native-terminals"), null);
  await render(true, true, false);
  const switchButton = control("native-terminals");
  assert.ok(switchButton?.disabled);
  const details = document.getElementById(switchButton.getAttribute("aria-describedby") ?? "");
  assert.match(details?.textContent ?? "", /Edit organization settings/);
  assert.match(details?.textContent ?? "", /private access code.*outside the sandbox.*local permissions/);
  assert.match(container.textContent ?? "", /Work sent by agents runs in the sandbox on personal computersRequired/);
  await act(async () => switchButton.click());
  assert.deepEqual(writes, []);
});

test("the native terminal opt-in is independent of the run code rule and can be revoked", async (t) => {
  const { render, control, writes, container } = await mountRules(t);
  await render(true, true);
  const terminal = control("native-terminals");
  assert.equal(terminal?.getAttribute("aria-checked"), "false");
  assert.match(container.textContent ?? "", /Terminal access is blocked while the remote code rule is off/);
  await act(async () => terminal?.click());
  await until(() => terminal?.getAttribute("aria-checked") === "true");
  assert.match(container.textContent ?? "", /Saved\. Terminal access still requires remote code/);
  assert.equal(control("run-code")?.getAttribute("aria-checked"), "false");
  await act(async () => control("run-code")?.click());
  await until(() => !(container.textContent ?? "").includes("Terminal access is blocked"));
  await act(async () => terminal?.click());
  await until(() => terminal?.getAttribute("aria-checked") === "false");
  assert.deepEqual(writes, [{ nativeTerminals: true }, { runCode: true }, { nativeTerminals: false }]);
  assert.match(container.textContent ?? "", /Work sent by agents runs in the sandbox on personal computersRequired/);
});

test("the terminal switch stays off if the feature was disabled before the save", async (t) => {
  const { render, control, writes, container } = await mountRules(t, { terminalsUnavailable: true });
  await render(true, true);
  const terminal = control("native-terminals");
  await act(async () => terminal?.click());
  await until(() => !!container.querySelector('[role="alert"]'));
  assert.match(container.querySelector('[role="alert"]')?.textContent ?? "", /Native terminals are unavailable/);
  assert.equal(terminal?.getAttribute("aria-checked"), "false");
  assert.deepEqual(writes, [{ nativeTerminals: true }]);
});
