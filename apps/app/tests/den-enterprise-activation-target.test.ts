import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import {
  initializeDenBootstrapConfig, readDenBootstrapConfig, readDenSettings, refreshDenBootstrapConfigFromShell,
  resolveDenBaseUrlsForDestination, setDenBootstrapConfig, writeDenSettings,
} from "../src/app/lib/den";
import { exchangeHandoffAndSignIn, isActivationDeclinedError } from "../src/app/lib/den-handoff";
import { denDeviceLogin } from "../src/app/lib/den-device-login";
import type { DesktopBootstrapConfig, DesktopCommandResult } from "@openwork/types/desktop-ipc";

const WEB = "https://portal.example.test";
const API = "https://api-portal.example.test";
const UNTRUSTED = "https://untrusted.example.test";
const TOKEN = "opaque-test-approval";
const approved = { status: "approved" as const, webOrigin: WEB, apiOrigin: API, approvalToken: TOKEN };

beforeEach(async () => {
  GlobalRegistrator.register({ url: "http://localhost:5173/" });
  await initializeDenBootstrapConfig();
  await setDenBootstrapConfig({ baseUrl: WEB, apiBaseUrl: UNTRUSTED, requireSignin: true });
  writeDenSettings({ baseUrl: WEB, apiBaseUrl: UNTRUSTED, authToken: null }, { persistBootstrap: false });
});
afterEach(async () => {
  denDeviceLogin.cancel();
  Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__");
  await GlobalRegistrator.unregister();
});

function install(result: DesktopCommandResult<"resolveEnterpriseActivationTarget"> = approved, flavor = "enterprise", changedRuntimeApi?: string,
  faults: { confirm?: () => Promise<void>; commitError?: Error } = {}) {
  const calls: Array<{ command: string; input: unknown }> = [];
  const requests: string[] = [];
  let bootstrap: DesktopBootstrapConfig = readDenBootstrapConfig();
  const approvedApi = result.status === "approved" ? result.apiOrigin : API;
  Reflect.set(window, "__OPENWORK_ELECTRON__", {
    meta: { distribution: { flavor, requireActivation: true } },
    async invokeDesktop(command: string, input: unknown) {
      calls.push({ command, input });
      if (command === "resolveEnterpriseActivationTarget") {
        await faults.confirm?.();
        return result;
      }
      if (command === "setDesktopBootstrapConfig") {
        if (faults.commitError) throw faults.commitError;
        bootstrap = { ...(input as DesktopBootstrapConfig), ...(changedRuntimeApi ? { apiBaseUrl: changedRuntimeApi } : {}) };
        return bootstrap;
      }
      if (command === "getDesktopBootstrapConfig") return bootstrap;
      if (command === "__fetch") {
        const url = String(input);
        requests.push(url);
        const path = new URL(url).pathname;
        const body = path === "/api/runtime-config" ? (changedRuntimeApi ? { denApiUrl: changedRuntimeApi } : null)
          : path === "/v1/auth/desktop-handoff/exchange" ? { token: "new-session", user: null, organization: null }
          : path === "/v1/features" ? { features: { remoteDesktopDeviceLogin: true } }
          : path === "/api/auth/device/code" ? { device_code: "fixture-code", user_code: "ABCD-EFGH", expires_in: 900, interval: 1 }
          : path === "/api/auth/device/token" ? { access_token: "new-device-session" }
          : path === "/v1/me" ? { user: { id: "user", email: "member@example.test" }, session: { activeOrganizationId: "org" } }
          : path === "/v1/me/orgs" ? { activeOrgId: "org", orgs: [{ id: "org", name: "Workspace" }] }
          : null;
        if (path !== "/api/runtime-config") expect(new URL(url).origin).toBe(approvedApi);
        return { status: body ? 200 : 404, statusText: "", headers: [["content-type", "application/json"]], body: JSON.stringify(body) };
      }
      throw new Error(`Unexpected command ${command}`);
    },
  });
  return { calls, requests };
}

test("Enterprise destination ignores both supplied and stored API hints and uses main approval", async () => {
  const s = install();
  expect(await resolveDenBaseUrlsForDestination({ baseUrl: WEB, apiBaseUrl: UNTRUSTED })).toEqual({ baseUrl: WEB, apiBaseUrl: API, approvalToken: TOKEN });
  expect(s.calls).toEqual([{ command: "resolveEnterpriseActivationTarget", input: { baseUrl: WEB } }]);
  expect(s.requests).toEqual([]);
});

test("Enterprise commit and shell refresh keep the bound API when runtime config changes", async () => {
  const s = install(approved, "enterprise", UNTRUSTED);
  const next = await setDenBootstrapConfig({ baseUrl: WEB, apiBaseUrl: UNTRUSTED, requireSignin: true,
    enterpriseApprovalToken: TOKEN,
    enterpriseActivation: { activatedAt: "2026-12-01T00:00:00.000Z", denBaseUrl: WEB, denApiBaseUrl: API },
  });
  expect(s.calls[0].input).toMatchObject({ apiBaseUrl: API });
  expect(next.apiBaseUrl).toBe(API);
  expect((await refreshDenBootstrapConfigFromShell()).apiBaseUrl).toBe(API);
  expect(readDenSettings().apiBaseUrl).toBe(API);
  expect(s.requests).toEqual([]);
});

test("same-origin approved destination retains the pre-approval token", async () => {
  install({ ...approved, apiOrigin: WEB });
  expect(await resolveDenBaseUrlsForDestination({ baseUrl: WEB })).toEqual({ baseUrl: WEB, apiBaseUrl: WEB, approvalToken: TOKEN });
});

test("an exact already-bound pair requires no deferred commit token", async () => {
  install({ status: "approved", webOrigin: WEB, apiOrigin: API, alreadyBound: true });
  expect((await resolveDenBaseUrlsForDestination({ baseUrl: WEB })).approvalToken).toBeUndefined();
});

test("decline is a typed cancellation and never starts grant exchange", async () => {
  const s = install({ status: "declined", webOrigin: WEB, apiOrigin: API });
  let caught: unknown;
  try { await resolveDenBaseUrlsForDestination({ baseUrl: WEB, apiBaseUrl: UNTRUSTED }); } catch (error) { caught = error; }
  expect(isActivationDeclinedError(caught)).toBe(true);
  expect(await exchangeHandoffAndSignIn("fixture-grant", { baseUrl: WEB, desktopInitiated: false })).toMatchObject({ ok: false, grantConsumed: false });
  expect(s.requests).toEqual([]);
});

for (const status of ["unavailable", "invalid"] as const) {
  test(`${status} discovery reports the appropriate recovery with no same-origin fallback`, async () => {
    const message = status === "invalid"
      ? `${WEB} sent server settings OpenWork can't use. Contact your IT team.`
      : `Couldn't verify server settings for ${WEB}. Check your network or VPN and try again.`;
    const s = install({ status, reason: "fixture", message });
    await expect(resolveDenBaseUrlsForDestination({ baseUrl: WEB, apiBaseUrl: UNTRUSTED })).rejects.toThrow(message);
    expect(await exchangeHandoffAndSignIn("fixture-grant", { baseUrl: WEB, desktopInitiated: false })).toMatchObject({ ok: false, error: message, grantConsumed: false });
    expect(s.requests).toEqual([]);
  });
}

test("non-Enterprise explicit API destination remains backward compatible", async () => {
  const s = install(approved, "public");
  expect(await resolveDenBaseUrlsForDestination({ baseUrl: WEB, apiBaseUrl: API })).toEqual({ baseUrl: WEB, apiBaseUrl: API });
  expect(s.calls).toEqual([]);
});

for (const startingWeb of [WEB, "https://previous.example.test"]) {
  test(`handoff approves before exchanging and commits pre-approval for ${startingWeb === WEB ? "same-Web re-sign-in" : "server switch"}`, async () => {
    await setDenBootstrapConfig({ baseUrl: startingWeb, apiBaseUrl: UNTRUSTED, requireSignin: true });
    writeDenSettings({ baseUrl: startingWeb, apiBaseUrl: UNTRUSTED }, { persistBootstrap: false });
    const s = install();
    expect(await exchangeHandoffAndSignIn("fixture-grant", { baseUrl: WEB, apiBaseUrl: UNTRUSTED, desktopInitiated: false })).toMatchObject({ ok: true });
    expect(s.calls[0]).toEqual({ command: "resolveEnterpriseActivationTarget", input: { baseUrl: WEB } });
    expect(s.requests[0]).toBe(`${API}/v1/auth/desktop-handoff/exchange`);
    const commits = s.calls.filter(({ command }) => command === "setDesktopBootstrapConfig");
    expect(commits).toHaveLength(1);
    expect(commits[0].input).toMatchObject({ baseUrl: WEB, enterpriseApprovalToken: TOKEN,
      enterpriseActivation: { denBaseUrl: WEB, denApiBaseUrl: API } });
    expect(readDenSettings().authToken).toBe("new-session");
  });
}

test("same-origin handoff exchanges against the approved root and commits an explicit same-origin marker", async () => {
  const s = install({ ...approved, apiOrigin: WEB });
  expect(await exchangeHandoffAndSignIn("fixture-grant", { baseUrl: WEB, desktopInitiated: false })).toMatchObject({ ok: true });
  expect(s.requests[0]).toBe(`${WEB}/v1/auth/desktop-handoff/exchange`);
  expect(s.calls.find(({ command }) => command === "setDesktopBootstrapConfig")?.input).toMatchObject({
    enterpriseApprovalToken: TOKEN, enterpriseActivation: { denBaseUrl: WEB, denApiBaseUrl: WEB },
  });
});

async function waitForDeviceLogin() {
  const deadline = Date.now() + 4000;
  while (["pending", "approved"].includes(denDeviceLogin.status().state) && Date.now() < deadline) await Bun.sleep(10);
  return denDeviceLogin.status();
}

test("Enterprise device login resolves before discovery and preserves approval through polling and commit", async () => {
  const s = install();
  await denDeviceLogin.start({ baseUrl: WEB, apiBaseUrl: "http://not-trusted.invalid", force: true });
  expect((await waitForDeviceLogin()).state).toBe("signed_in");
  expect(s.calls[0]).toEqual({ command: "resolveEnterpriseActivationTarget", input: { baseUrl: WEB } });
  expect(s.requests[0]).toBe(`${API}/v1/features`);
  const commits = s.calls.filter(({ command }) => command === "setDesktopBootstrapConfig");
  expect(commits).toHaveLength(1);
  expect(commits[0].input).toMatchObject({ enterpriseApprovalToken: TOKEN, enterpriseActivation: { denBaseUrl: WEB, denApiBaseUrl: API } });
});

test("15 seconds in native confirmation does not spend the startup network budget", async () => {
  let now = Date.now();
  let approve!: () => void;
  const confirmation = new Promise<void>((resolve) => { approve = resolve; });
  const s = install(approved, "enterprise", undefined, { confirm: () => confirmation });
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  const timers: Array<{ deadline: number; controller: AbortController }> = [];
  const timeout = spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    timers.push({ deadline: now + ms, controller });
    return controller.signal;
  });
  try {
    const start = denDeviceLogin.start({ baseUrl: WEB });
    expect(s.calls[0]?.command).toBe("resolveEnterpriseActivationTarget");
    expect(s.requests).toEqual([]);
    now += 15_000;
    for (const timer of timers) if (now >= timer.deadline) timer.controller.abort();
    approve();
    expect(await start).toHaveProperty("userCode", "ABCD-EFGH");
    expect(s.requests).toEqual([`${API}/v1/features`, `${API}/api/auth/device/code`]);
    expect(timers[0]?.deadline).toBe(now + 10_000);
  } finally { denDeviceLogin.cancel(); approve(); timeout.mockRestore(); clock.mockRestore(); }
});

test("cancelling during native confirmation prevents discovery even if approval arrives later", async () => {
  let approve!: () => void;
  const confirmation = new Promise<void>((resolve) => { approve = resolve; });
  const s = install(approved, "enterprise", undefined, { confirm: () => confirmation });
  const start = denDeviceLogin.start({ baseUrl: WEB, requestId: "cancelled" });
  expect(denDeviceLogin.cancel("cancelled")).toEqual({ state: "failed", message: "Device sign-in was cancelled." });
  approve();
  await start;
  expect(s.requests).toEqual([]);
  expect(denDeviceLogin.status("cancelled")).toEqual({ state: "failed", message: "Device sign-in was cancelled." });
});

const recovery = (message: string) => ({ state: "failed", reason: "activation_recovery", message });

for (const { target, message } of [
  { target: { status: "unavailable", reason: "confirmation_unavailable", message: "Open OpenWork and try again." }, message: "Open OpenWork and try again." },
  { target: { status: "invalid", reason: "invalid_api_origin", message: `${WEB} sent server settings OpenWork can't use. Contact your IT team.` }, message: `${WEB} sent server settings OpenWork can't use. Contact your IT team.` },
  { target: { status: "declined", webOrigin: WEB, apiOrigin: API }, message: "Linking was cancelled." },
] as const) {
  test(`Enterprise device login shows ${target.status} recovery before network discovery`, async () => {
    const s = install(target);
    expect(await denDeviceLogin.start({ baseUrl: WEB })).toEqual(recovery(message));
    expect(denDeviceLogin.status()).toEqual(recovery(message));
    expect(s.requests).toEqual([]);
    expect(readDenSettings().authToken).toBeNull();
  });
}

test("expired Enterprise pre-approval preserves the main-process recovery through device enrollment", async () => {
  const message = "Sign-in took too long. Start sign-in again.";
  const commitError = new Error(`Error invoking remote method 'openwork:desktop:invoke': Error: activation_unavailable: ${message}`);
  const s = install(approved, "enterprise", undefined, { commitError });
  expect(await denDeviceLogin.start({ baseUrl: WEB })).toHaveProperty("userCode");
  expect(await waitForDeviceLogin()).toEqual(recovery(message));
  expect(s.calls.find(({ command }) => command === "setDesktopBootstrapConfig")?.input).toMatchObject({ enterpriseApprovalToken: TOKEN });
  expect(readDenSettings().authToken).toBeNull();
});

test("untyped bootstrap failures do not expose internal enrollment details", async () => {
  install(approved, "enterprise", undefined, { commitError: new Error("Private write failure: activation_unavailable: internal detail") });
  expect(await denDeviceLogin.start({ baseUrl: WEB })).toHaveProperty("userCode");
  expect(await waitForDeviceLogin()).toEqual({ state: "failed", message: "Device sign-in failed. Try again or use the sign-in link." });
  expect(readDenSettings().authToken).toBeNull();
});
