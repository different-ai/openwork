import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { enterpriseActivationComplete, desktopActivationRequired } from "./desktop-distribution.mjs";
import { persistConnectLinkBranding } from "./connect-link-branding.mjs";
import { ACTIVATION_CONFIRM_UNAVAILABLE_MESSAGE } from "./enterprise-activation-confirm.mjs";

const WEB = "https://portal.example.com";
const API = "https://api-portal.example.com";
const PREVIOUS = "https://previous.example.net";
const NOW = "2026-12-01T00:00:00.000Z";
const source = await readFile(new URL("./main.mjs", import.meta.url), "utf8");
// Execute the shipped handler with isolated dependencies, without importing Electron's app singleton.
const handlerSource = source.slice(source.indexOf("async function persistConnectLinkClaimsInner("), source.indexOf("\nfunction normalizePlatform("));
function setup({ previousWeb = WEB, previousApi = API, api = null, status = "approved" } = {}) {
  let config = previousWeb ? { enterpriseActivation: { activatedAt: NOW, denBaseUrl: previousWeb, denApiBaseUrl: previousApi } } : {};
  const confirmations = [], writes = [];
  const dependencies = {
    DESKTOP_DISTRIBUTION: { flavor: "enterprise", requireActivation: true },
    workspaceStore: {
      readDesktopBootstrapConfigSync: () => config,
      setDesktopBootstrapConfig: async (settings, enterpriseActivation) => { writes.push({ settings, enterpriseActivation }); return config = { ...settings, enterpriseActivation }; },
    },
    connectLinkReplayGuard: { has: async () => false, remember: async () => true },
    enterpriseActivationComplete, desktopActivationRequired,
    confirmActivation: async (input) => { confirmations.push(input); return { status }; },
    withStartupPhase: async (_phase, callback) => callback(),
    persistConnectLinkBranding, ACTIVATION_CONFIRM_UNAVAILABLE_MESSAGE,
    applyBrandIconUrl: async () => {}, brandIconFailure: () => {}, onDesktopActivated: async () => {},
  };
  const run = new Function(...Object.keys(dependencies), `${handlerSource}; return persistConnectLinkClaimsInner;`)(...Object.values(dependencies));
  const claims = { den: { baseUrl: WEB, ...(api ? { apiBaseUrl: api } : {}) }, requireSignin: true, brand: { appName: "Workspace" } };
  return { run: () => run({ claims, transport: "exchange" }), confirmations, writes };
}

test("declining a Connect-link API change cannot pass via object truthiness", async () => {
  const s = setup({ status: "declined" });
  assert.deepEqual(await s.run(), { ok: false, code: "activation_declined", message: "Activation was cancelled." });
  assert.equal(s.confirmations[0].reason, "api_change");
  assert.deepEqual(s.writes, []);
});

test("an unavailable modal is not reported as a user decline", async () => {
  const s = setup({ status: "unavailable" });
  await assert.rejects(s.run(), { message: "Open OpenWork and try again." });
  assert.deepEqual(s.writes, []);
});

for (const api of [null, WEB]) {
  test(`explicit same-origin stored marker does not false-prompt for ${api}`, async () => {
    const s = setup({ previousApi: WEB, api });
    assert.equal((await s.run()).ok, true);
    assert.deepEqual(s.confirmations, []);
    assert.equal(s.writes[0].enterpriseActivation.denApiBaseUrl, WEB);
  });
}

test("a matching split API with a trailing slash does not prompt again", async () => {
  const s = setup({ previousApi: `${API}/`, api: API });
  assert.equal((await s.run()).ok, true);
  assert.deepEqual(s.confirmations, []);
  assert.equal(s.writes[0].enterpriseActivation.denApiBaseUrl, API);
});

test("a Connect link explicitly confirms a legacy same-origin backfill", async () => {
  const s = setup({ previousApi: null });
  assert.equal((await s.run()).ok, true);
  assert.equal(s.confirmations[0].reason, "api_backfill");
  assert.equal(s.writes[0].enterpriseActivation.denApiBaseUrl, WEB);
});

test("dropping a split API requires symmetric confirmation", async () => {
  const s = setup();
  assert.equal((await s.run()).ok, true);
  assert.deepEqual(s.confirmations, [{ origin: WEB, apiOrigin: null, previousOrigin: WEB, previousApiOrigin: API, reason: "api_change" }]);
  assert.equal(s.writes[0].enterpriseActivation.denApiBaseUrl, WEB);
});

test("a server switch normalizes previous same-origin API against its own Web origin", async () => {
  const s = setup({ previousWeb: PREVIOUS, previousApi: PREVIOUS, api: API });
  assert.equal((await s.run()).ok, true);
  assert.deepEqual(s.confirmations, [{ origin: WEB, apiOrigin: API, previousOrigin: PREVIOUS, previousApiOrigin: null, reason: "server_switch" }]);
});
