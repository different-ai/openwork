import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { createDesktopBootstrapSetter } from "./desktop-bootstrap-ipc.mjs";
import { createEnterpriseActivationConfirm } from "./enterprise-activation-confirm.mjs";
import { desktopActivationRequired, enterprisePreactivationCommandAllowed, PUBLIC_DESKTOP_DISTRIBUTION } from "./desktop-distribution.mjs";

const WEB = "https://portal.example.com";
const API = "https://api-portal.example.com";
const OTHER = "https://other.example.net";
const NOW = "2026-12-08T12:00:00.000Z";
const EXISTING = { activatedAt: "2026-12-01T12:00:00.000Z", denBaseUrl: WEB };
const DISTRIBUTION = { flavor: "enterprise", requireActivation: true };

function setup({ previous = {}, runtime = () => Response.json({ denApiUrl: API }), isDevMode = false,
  confirmActivation = async () => ({ status: "approved" }), now = () => new Date(NOW),
  distribution = DISTRIBUTION, runtimeConfigTimeoutMs } = {}) {
  let config = previous;
  const requests = [], writes = [], activated = [], confirmations = [];
  const set = createDesktopBootstrapSetter({
    store: {
      readDesktopBootstrapConfigSync: () => config,
      setDesktopBootstrapConfig: async (...args) => {
        writes.push(args);
        const [requested, activation = config.enterpriseActivation] = args;
        config = { ...requested, enterpriseActivation: activation };
        return config;
      },
    },
    fetcher: async (url, init) => { requests.push({ url, init }); return runtime(init); },
    distribution, now, isDevMode, runtimeConfigTimeoutMs, desktopActivationRequired,
    onActivated: async (next) => { activated.push(next); },
    confirmActivation: (input) => { confirmations.push(input); return confirmActivation(input); },
  });
  return { set, resolve: set.resolveEnterpriseActivationTarget, requests, writes, activated, confirmations,
    current: () => config, mutate: (next) => { config = next; } };
}
function request(baseUrl = WEB, apiOrigin = API, approvalToken) {
  return { baseUrl, requireSignin: true, enterpriseApprovalToken: approvalToken,
    enterpriseActivation: { denBaseUrl: baseUrl, activatedAt: "renderer", denApiBaseUrl: apiOrigin } };
}

test("custom split pair is approved before exchange and committed once without discovery or a second prompt", async () => {
  assert.equal(enterprisePreactivationCommandAllowed("resolveEnterpriseActivationTarget"), true);
  const s = setup();
  const approved = await s.resolve({ baseUrl: WEB });
  assert.equal(approved.status, "approved");
  assert.match(approved.approvalToken, /^[0-9a-f-]{36}$/);
  assert.deepEqual(s.writes, []);
  assert.deepEqual(s.confirmations, [{ origin: WEB, apiOrigin: API, previousOrigin: null, previousApiOrigin: null, reason: "initial" }]);
  const next = await s.set(request(WEB, API, approved.approvalToken));
  assert.deepEqual(next.enterpriseActivation, { activatedAt: NOW, denBaseUrl: WEB, denApiBaseUrl: API });
  assert.equal(next.enterpriseApprovalToken, undefined);
  assert.equal(s.requests.length, 1);
  assert.equal(s.confirmations.length, 1);
  assert.deepEqual(s.activated, [next]);
  assert.equal(s.requests[0].url, `${WEB}/api/runtime-config`);
  assert.equal(s.requests[0].init.redirect, "error");
  assert.equal(s.requests[0].init.credentials, "omit");
  assert.equal(s.requests[0].init.method, "GET");
  assert.deepEqual(s.requests[0].init.headers, { Accept: "application/json" });
  assert.ok(s.requests[0].init.signal instanceof AbortSignal);
  await assert.rejects(s.set(request(WEB, API, approved.approvalToken)), { code: "activation_unavailable" });
});

for (const apiOrigin of [WEB, API, "https://independent.example.org:8443"]) {
  test(`direct confirmation persists an explicit resolved API marker: ${apiOrigin}`, async () => {
    const s = setup({ runtime: () => Response.json({ denApiUrl: apiOrigin }) });
    const next = await s.set(request(WEB));
    assert.deepEqual(next.enterpriseActivation, { activatedAt: NOW, denBaseUrl: WEB, denApiBaseUrl: apiOrigin });
    assert.equal(next.apiBaseUrl, apiOrigin);
  });
}

test("explicit same-origin approval is consumed and exact already-bound pairs do not prompt", async () => {
  const s = setup({ runtime: () => Response.json({ denApiUrl: WEB }) });
  const approved = await s.resolve({ baseUrl: WEB });
  await s.set(request(WEB, WEB, approved.approvalToken));
  assert.equal(s.current().enterpriseActivation.denApiBaseUrl, WEB);
  assert.deepEqual(await s.resolve({ baseUrl: WEB }), { status: "approved", webOrigin: WEB, apiOrigin: WEB, alreadyBound: true });
  assert.equal(s.confirmations.length, 1);
});

test("legacy backfill prompts only on explicit resolution and preserves the activation timestamp", async () => {
  const s = setup({ previous: { enterpriseActivation: EXISTING } });
  await Promise.all([s.set(request()), s.set(request())]);
  assert.deepEqual(s.current().enterpriseActivation, EXISTING);
  assert.deepEqual(s.confirmations, []);
  assert.deepEqual(s.requests, []);

  const approved = await s.resolve({ baseUrl: WEB });
  assert.equal(approved.status, "approved");
  await s.set(request(WEB, API, approved.approvalToken));
  assert.deepEqual(s.current().enterpriseActivation, { ...EXISTING, denApiBaseUrl: API });
  assert.equal(s.confirmations[0].reason, "api_backfill");
  assert.equal(s.confirmations.length, 1);
  assert.equal(s.requests.length, 1);
  assert.deepEqual(s.activated, []);
});

for (const status of ["declined", "unavailable"]) {
  test(`direct ${status} is not treated as object-truthiness approval`, async () => {
    const s = setup({ confirmActivation: async () => ({ status }) });
    await assert.rejects(s.set(request()), { code: `activation_${status}` });
    assert.deepEqual(s.writes, []);
  });
}

const confirmationRequired = "OpenWork Enterprise needs to trust this server before remote sign-in. Open OpenWork on that computer, confirm the server addresses, then run `openwork login` again.";

for (const [name, boundApi, runtime] of [
  ["split", API, () => Response.json({ denApiUrl: API })],
  ["same-origin", WEB, () => Response.json({ denApiUrl: WEB })],
  ["offline", API, () => new Response(null, { status: 503 })],
  ["invalid discovery", API, () => Response.json({ denApiUrl: "https://169.254.169.254" })],
]) {
  test(`read-only resolution approves the already-bound pair: ${name}`, async () => {
    const s = setup({ previous: { enterpriseActivation: { ...EXISTING, denApiBaseUrl: boundApi } }, runtime });
    assert.deepEqual(await s.resolve({ baseUrl: `${WEB}/setup`, allowPrompt: false }), {
      status: "approved", webOrigin: WEB, apiOrigin: boundApi, alreadyBound: true,
    });
    assert.deepEqual(s.confirmations, []);
    assert.deepEqual(s.writes, []);
    assert.deepEqual(s.activated, []);
    assert.equal(s.requests.length, 1);
    assert.equal(s.requests[0].url, `${WEB}/api/runtime-config`);
    assert.equal(s.requests[0].init.redirect, "error");
    assert.equal(s.requests[0].init.credentials, "omit");
  });
}

for (const [reason, web, activation] of [
  ["initial", WEB, undefined],
  ["server_switch", OTHER, { ...EXISTING, denApiBaseUrl: API }],
  ["api_change", WEB, { ...EXISTING, denApiBaseUrl: OTHER }],
  ["api_backfill", WEB, EXISTING],
]) {
  test(`read-only resolution never confirms or records a decline: ${reason}`, async () => {
    const s = setup({ previous: { enterpriseActivation: activation } });
    assert.deepEqual(await s.resolve({ baseUrl: web, allowPrompt: false }), {
      status: "confirmation_required", reason: "desktop_confirmation_required", webOrigin: web,
      apiOrigin: API, message: confirmationRequired,
    });
    assert.deepEqual(s.confirmations, []);
    assert.deepEqual(s.writes, []);
    assert.deepEqual(s.activated, []);
    assert.equal(s.requests[0].url, `${web}/api/runtime-config`);
    // A silently recorded decline would suppress this later Desktop prompt.
    assert.match((await s.resolve({ baseUrl: web, allowPrompt: true })).approvalToken, /^[0-9a-f-]{36}$/);
    assert.equal(s.confirmations.length, 1);
    assert.equal(s.confirmations[0].reason, reason);
  });
}

test("read-only resolution neither clears a UI approval nor opens a second prompt", async () => {
  const s = setup();
  const approved = await s.resolve({ baseUrl: WEB });
  assert.equal((await s.resolve({ baseUrl: WEB, allowPrompt: false })).status, "confirmation_required");
  assert.equal((await s.set(request(WEB, API, approved.approvalToken))).enterpriseActivation.denApiBaseUrl, API);
  assert.equal(s.confirmations.length, 1);
});

for (const [minutes, succeeds] of [[15.99, true], [16, false]]) {
  test(`pre-approval ${succeeds ? "still works" : "expires"} at ${minutes} minutes`, async () => {
    let clock = Date.parse(NOW);
    const s = setup({ now: () => new Date(clock) });
    const approved = await s.resolve({ baseUrl: WEB });
    clock += minutes * 60_000;
    const commit = s.set(request(WEB, API, approved.approvalToken));
    if (succeeds) {
      assert.equal((await commit).enterpriseActivation.denApiBaseUrl, API);
    } else {
      await assert.rejects(commit, { code: "activation_unavailable", message: "Sign-in took too long. Start sign-in again." });
      assert.deepEqual(s.writes, []);
    }
  });
}

for (const invalidate of ["settings write", "clear", "switch", "external activation change", "new approval", "wrong API", "null API", "wrong Web", "wrong token", "no bind"]) {
  test(`pre-approval fails closed after ${invalidate}`, async () => {
    const s = setup();
    const approved = await s.resolve({ baseUrl: WEB });
    if (invalidate === "settings write") await s.set({ baseUrl: WEB });
    if (invalidate === "clear") { s.set.clearPreApprovals(); s.mutate({}); }
    if (invalidate === "switch") await s.set(request(OTHER));
    if (invalidate === "external activation change") s.mutate({ enterpriseActivation: EXISTING });
    if (invalidate === "new approval") await s.resolve({ baseUrl: WEB });
    const commit = request(invalidate === "wrong Web" ? OTHER : WEB,
      invalidate === "wrong API" ? OTHER : invalidate === "null API" ? null : API,
      invalidate === "wrong token" ? "guessed" : approved.approvalToken);
    if (invalidate === "no bind") delete commit.enterpriseActivation;
    const before = s.writes.length;
    await assert.rejects(s.set(commit), { code: "activation_unavailable" });
    assert.equal(s.writes.length, before);
  });
}

test("ordinary settings writes never consume pre-approval or trigger discovery", async () => {
  const s = setup();
  await s.resolve({ baseUrl: WEB });
  await s.set({ baseUrl: WEB, enterpriseApprovalToken: undefined });
  assert.equal(s.requests.length, 1);
  assert.equal(s.current().enterpriseActivation, undefined);
});

test("an unavailable native window does not suppress a later explicit retry", async () => {
  let window = null;
  let prompts = 0;
  const confirmActivation = createEnterpriseActivationConfirm({ getWindow: () => window, env: {},
    showConfirmationDialog: async () => { prompts++; return { status: "approved" }; } });
  const s = setup({ previous: { enterpriseActivation: EXISTING }, confirmActivation });
  assert.deepEqual(await s.resolve({ baseUrl: WEB }), {
    status: "unavailable", reason: "confirmation_unavailable", message: "Open OpenWork and try again.",
  });
  assert.deepEqual(s.current().enterpriseActivation, EXISTING);
  assert.equal(prompts, 0);
  window = { isMinimized: () => false, show() {}, focus() {} };
  assert.equal((await s.resolve({ baseUrl: WEB })).status, "approved");
  assert.equal(prompts, 1);
});

test("same-Web re-sign-in with changed API requires a token-bound confirmation", async () => {
  const s = setup({ previous: { baseUrl: WEB, enterpriseActivation: { ...EXISTING, denApiBaseUrl: OTHER } } });
  const approved = await s.resolve({ baseUrl: WEB });
  assert.equal(s.confirmations[0].reason, "api_change");
  assert.equal(s.confirmations[0].previousApiOrigin, OTHER);
  await s.set(request(WEB, API, approved.approvalToken));
  assert.equal(s.current().enterpriseActivation.denApiBaseUrl, API);
  assert.equal(s.confirmations.length, 1);
});

test("server switch preserves previous context and does not run first-activation hooks", async () => {
  const s = setup({ previous: { enterpriseActivation: { ...EXISTING, denApiBaseUrl: API } } });
  await s.set(request(OTHER));
  assert.equal(s.confirmations[0].reason, "server_switch");
  assert.equal(s.confirmations[0].previousOrigin, WEB);
  assert.deepEqual(s.activated, []);
});

for (const denApiUrl of ["/api/den", `${WEB}/api/den`, `${WEB}/api/den/`]) {
  test(`same-origin proxy ${denApiUrl} stays bound through sign-in and offline reuse`, async () => {
    const proxy = `${WEB}/api/den`;
    let offline = false;
    const s = setup({ runtime: () => offline ? new Response(null, { status: 503 }) : Response.json({ denApiUrl }) });
    assert.equal((await s.resolve({ baseUrl: WEB, allowPrompt: false })).status, "confirmation_required");
    const approval = await s.resolve({ baseUrl: WEB });
    assert.equal(approval.apiOrigin, WEB);
    assert.equal(approval.apiBaseUrl, proxy);
    const next = await s.set(request(WEB, proxy, approval.approvalToken));
    assert.equal(next.apiBaseUrl, proxy);
    assert.equal(next.enterpriseActivation.denApiBaseUrl, proxy);
    assert.equal((await s.resolve({ baseUrl: WEB })).alreadyBound, true);
    offline = true;
    assert.equal((await s.resolve({ baseUrl: WEB })).apiBaseUrl, proxy);
    assert.equal(s.confirmations.length, 1);
  });
}

test("local development supports the same-origin proxy", async () => {
  const baseUrl = "http://localhost:3005";
  const s = setup({ isDevMode: true, runtime: () => Response.json({ denApiUrl: "/api/den" }) });
  assert.equal((await s.set(request(baseUrl))).apiBaseUrl, `${baseUrl}/api/den`);
});

const invalidApis = ["http://api.example.com", "/other", `${WEB}/other`, `${WEB}/x/../api/den`, `${WEB}/api/den?`, `${API}/api/den`, `${API}/?`, `${API}/#`,
  "https://user:pass@api.example.com", "https://@api.example.com", "https://localhost", "https://localhost.",
  "https://127.1.2.3", "https://0.1.2.3", "https://169.254.169.254", "https://100.100.100.200", "https://[::1]",
  "https://[::]", "https://[fe80::1]", "https://[febf::1]", "https://[fd00:ec2::254]", "https://[::ffff:169.254.169.254]",
  "https://[::ffff:127.0.0.1]", "https://[::ffff:0.0.0.0]", "https://2130706433"];
for (const denApiUrl of invalidApis) {
  test(`invalid API origin is refused without prompting: ${denApiUrl}`, async () => {
    const s = setup({ runtime: () => Response.json({ denApiUrl }) });
    const result = await s.resolve({ baseUrl: WEB });
    assert.equal(result.status, "invalid");
    assert.equal(result.message, `${WEB} sent server settings OpenWork can't use. Contact your IT team.`);
    await assert.rejects(s.set(request()), { code: "activation_invalid", message: result.message });
    assert.deepEqual(s.confirmations, []);
    assert.deepEqual(s.writes, []);
  });
}
for (const [label, runtime, status] of [
  ["network", () => { throw new TypeError("Network failure"); }, "unavailable"],
  ["redirect rejection", () => { throw new TypeError("Redirect not allowed"); }, "unavailable"],
  ["302", () => new Response(null, { status: 302 }), "unavailable"],
  ["HTTP 500", () => new Response(null, { status: 500 }), "unavailable"],
  ["missing URL", () => Response.json({}), "invalid"],
  ["invalid JSON", () => new Response("{"), "invalid"],
  ["oversize", () => Response.json({ denApiUrl: API, padding: "x".repeat(64 * 1024) }), "invalid"],
]) {
  test(`discovery ${label} cannot silently bind same-origin`, async () => {
    const s = setup({ runtime });
    const result = await s.resolve({ baseUrl: WEB });
    assert.equal(result.status, status);
    assert.equal(result.message, status === "invalid"
      ? `${WEB} sent server settings OpenWork can't use. Contact your IT team.`
      : `Couldn't verify server settings for ${WEB}. Check your network or VPN and try again.`);
    await assert.rejects(s.set(request()), { code: `activation_${status}`, message: result.message });
    assert.deepEqual(s.writes, []);
    assert.deepEqual(s.confirmations, []);
  });
}

test("invalid web origin never fetches", async () => {
  const s = setup();
  for (const baseUrl of ["not a URL", "http://example.com", "https://169.254.169.254", "https://@example.com", `${WEB}/?`]) {
    assert.deepEqual(await s.resolve({ baseUrl }), {
      status: "invalid", reason: "invalid_web_origin", message: "Enter a valid OpenWork server address.",
    });
  }
  assert.deepEqual(s.requests, []);
});

test("dev loopback HTTP is allowed but metadata is still blocked", async () => {
  const baseUrl = "http://127.0.0.2:3005";
  const s = setup({ isDevMode: true, runtime: () => Response.json({ denApiUrl: baseUrl }) });
  assert.equal((await s.resolve({ baseUrl })).apiOrigin, baseUrl);
  assert.equal((await s.resolve({ baseUrl: "http://169.254.169.254" })).status, "invalid");
});

test("a stalled body is canceled at the deadline and later writes can proceed", { timeout: 1000 }, async () => {
  let canceled = false, released = false;
  const s = setup({ runtimeConfigTimeoutMs: 20, runtime: () => ({ ok: true, body: { getReader: () => ({
    read: () => new Promise(() => {}), cancel: async () => { canceled = true; }, releaseLock: () => { released = true; },
  }) } }) });
  assert.equal((await s.resolve({ baseUrl: WEB })).status, "unavailable");
  await s.set({ baseUrl: WEB });
  assert.equal(s.requests[0].init.signal.aborted, true);
  assert.equal(canceled, true);
  assert.equal(released, true);
});

test("resolution and writes are serialized; intervening write invalidates approval", async () => {
  const started = Promise.withResolvers(), confirmation = Promise.withResolvers();
  const s = setup({ confirmActivation: async () => { started.resolve(); return confirmation.promise; } });
  const resolving = s.resolve({ baseUrl: WEB });
  await started.promise;
  const writing = s.set({ baseUrl: OTHER });
  assert.deepEqual(s.writes, []);
  confirmation.resolve({ status: "approved" });
  const result = await resolving;
  await writing;
  await assert.rejects(s.set(request(WEB, API, result.approvalToken)), { code: "activation_unavailable" });
});

test("out-of-band mutation during discovery or confirmation cannot be overwritten", async () => {
  for (const phase of ["discovery", "confirmation"]) {
    const started = Promise.withResolvers(), pending = Promise.withResolvers();
    const s = setup({ runtime: phase === "discovery" ? () => { started.resolve(); return pending.promise; } : undefined,
      confirmActivation: phase === "confirmation" ? () => { started.resolve(); return pending.promise; } : undefined });
    const resolving = s.resolve({ baseUrl: WEB });
    await started.promise;
    s.mutate({ baseUrl: OTHER, enterpriseActivation: { ...EXISTING, denBaseUrl: OTHER } });
    pending.resolve(phase === "discovery" ? Response.json({ denApiUrl: API }) : { status: "approved" });
    assert.equal((await resolving).status, "unavailable");
    assert.deepEqual(s.writes, []);
  }
});

test("ordinary writes on a confirmed same-origin seat remain usable offline", async () => {
  const activation = { ...EXISTING, denApiBaseUrl: WEB };
  const s = setup({ previous: { enterpriseActivation: activation }, runtime: () => { throw new Error("Offline"); } });
  await s.set(request(WEB, WEB));
  assert.deepEqual(s.current().enterpriseActivation, activation);
  assert.deepEqual(s.requests, []);
  assert.deepEqual(s.confirmations, []);
});

test("invalid or mismatched activation requests cannot activate or fetch runtime config", async () => {
  const s = setup();
  for (const input of [request("https://@portal.example.com"), request("http://127.0.0.1")]) {
    await assert.rejects(s.set(input), { code: "activation_invalid", message: "Enter a valid OpenWork server address." });
  }
  assert.equal((await s.set({ ...request(), baseUrl: OTHER })).enterpriseActivation, undefined);
  assert.ok(s.writes.every((args) => args.length === 1));
  assert.deepEqual(s.requests, []);
  assert.deepEqual(s.activated, []);
});

test("a declined Web/API pair does not prompt again, but a different API can be approved", async () => {
  let clock = Date.parse(NOW), apiOrigin = API;
  const s = setup({ previous: { enterpriseActivation: EXISTING }, now: () => new Date(clock),
    runtime: () => Response.json({ denApiUrl: apiOrigin }),
    confirmActivation: async () => ({ status: apiOrigin === API ? "declined" : "approved" }) });
  assert.equal((await s.resolve({ baseUrl: WEB })).status, "declined");
  clock += 11 * 60_000;
  await s.set(request());
  assert.equal((await s.resolve({ baseUrl: WEB })).status, "declined");
  assert.equal(s.confirmations.length, 1);
  assert.deepEqual(s.current().enterpriseActivation, EXISTING);
  apiOrigin = OTHER;
  assert.equal((await s.resolve({ baseUrl: WEB })).status, "approved");
  assert.equal(s.confirmations.length, 2);
});

for (const apiOrigin of [API, WEB]) {
  for (const [label, runtime] of [["unavailable", () => { throw new Error("Offline"); }],
    ["invalid", () => Response.json({})]]) {
    test(`${label} discovery preserves the bound ${apiOrigin === WEB ? "same" : "split"}-origin seat`, async () => {
      const s = setup({ previous: { enterpriseActivation: { ...EXISTING, denApiBaseUrl: apiOrigin } }, runtime });
      assert.deepEqual(await s.resolve({ baseUrl: WEB }), { status: "approved", webOrigin: WEB, apiOrigin, alreadyBound: true });
      assert.deepEqual(s.confirmations, []);
      assert.deepEqual(s.writes, []);
      assert.notEqual((await s.resolve({ baseUrl: OTHER })).status, "approved");
    });
  }
}

test("unavailable discovery does not reuse a malformed persisted API URL", async () => {
  const s = setup({ previous: { enterpriseActivation: { ...EXISTING, denApiBaseUrl: "http://api.example.com" } },
    runtime: () => { throw new Error("Offline"); } });
  assert.equal((await s.resolve({ baseUrl: WEB })).status, "unavailable");
});

test("a direct write does not prompt when discovery still agrees with the normalized binding", async () => {
  const activation = { ...EXISTING, denApiBaseUrl: `${API}/` };
  const s = setup({ previous: { enterpriseActivation: activation } });
  const next = await s.set(request(WEB, OTHER));
  assert.equal(next.apiBaseUrl, API);
  assert.deepEqual(next.enterpriseActivation, activation);
  assert.equal(s.requests.length, 1);
  assert.deepEqual(s.confirmations, []);
  assert.deepEqual(await s.resolve({ baseUrl: WEB }), { status: "approved", webOrigin: WEB, apiOrigin: API, alreadyBound: true });
});

for (const phase of ["discovery", "confirmation"]) {
  test(`a direct setter does not overwrite an external mutation during ${phase}`, async () => {
    const started = Promise.withResolvers(), pending = Promise.withResolvers();
    const s = setup({ runtime: phase === "discovery" ? () => { started.resolve(); return pending.promise; } : undefined,
      confirmActivation: phase === "confirmation" ? () => { started.resolve(); return pending.promise; } : undefined });
    const setting = s.set(request());
    await started.promise;
    const externallyChanged = { baseUrl: OTHER };
    s.mutate(externallyChanged);
    pending.resolve(phase === "discovery" ? Response.json({ denApiUrl: API }) : { status: "approved" });
    assert.deepEqual(await setting, externallyChanged);
    assert.deepEqual(s.writes, []);
  });
}

test("runExclusive propagates failures without poisoning later operations", async () => {
  const s = setup();
  await assert.rejects(s.set.runExclusive(async () => { throw new Error("Write failed"); }), /Write failed/);
  assert.equal((await s.set(request())).enterpriseActivation.denApiBaseUrl, API);
});

test("requireActivation policy cannot be disabled or accidentally removed", async () => {
  const locked = setup();
  assert.equal((await locked.set({ baseUrl: WEB, requireActivation: false })).requireActivation, true);
  const publicBuild = setup({ distribution: PUBLIC_DESKTOP_DISTRIBUTION, previous: { requireActivation: true } });
  assert.equal((await publicBuild.set({ baseUrl: WEB })).requireActivation, true);
});

test("IPC invalidation paths are wired to the coordinator and resolution is sender-checked", async () => {
  const source = await readFile(new URL("./main.mjs", import.meta.url), "utf8");
  for (const command of ["clearDesktopBootstrapConfig", "resetOpenworkState", "nukeOpenworkAndOpencodeConfigAndExit"]) {
    const handler = source.slice(source.indexOf(`  "${command}": async`));
    assert.match(handler.slice(0, handler.indexOf('\n  "', 1)), /clearPreApprovals\(\)/);
  }
  assert.match(source, /async function persistConnectLinkClaims\(verified\)[\s\S]*?clearPreApprovals\(\)/);
  assert.match(source, /"resolveEnterpriseActivationTarget": async[\s\S]*?assertDesktopBootstrapSender\(event\)/);
  const preload = await readFile(new URL("./preload.mjs", import.meta.url), "utf8");
  assert.match(preload, /invokeDesktop\(command, \.\.\.args\)\s*\{\s*return ipcRenderer.invoke\("openwork:desktop", command, \.\.\.args\)/);
});
