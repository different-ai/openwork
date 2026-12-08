import assert from "node:assert/strict";
import { test } from "node:test";
import { createDesktopBootstrapSetter } from "./desktop-bootstrap-ipc.mjs";
import { desktopActivationRequired } from "./desktop-distribution.mjs";

const WEB = "https://openwork.example.com";
const API = "https://api.openwork.example.com";
const OTHER = "https://other.example.net";
const NOW = "2026-12-08T12:00:00.000Z";
const EXISTING = { activatedAt: "2026-12-01T12:00:00.000Z", denBaseUrl: `${WEB}/` };

function setup({ previous = {}, runtime = () => Response.json({ denApiUrl: WEB }), isDevMode = false, runtimeConfigTimeoutMs } = {}) {
  let config = previous;
  const requests = [];
  const writes = [];
  const activated = [];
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
    fetcher: async (url, init) => {
      requests.push({ url, init });
      return runtime(init);
    },
    distribution: { flavor: "cloud", requireActivation: true },
    now: () => new Date(NOW),
    isDevMode,
    onActivated: async (next) => { activated.push(next); },
    desktopActivationRequired,
    runtimeConfigTimeoutMs,
  });
  return { set, requests, writes, activated };
}

function request(denBaseUrl = WEB, baseUrl = WEB) {
  return {
    baseUrl,
    apiBaseUrl: OTHER,
    requireSignin: true,
    enterpriseActivation: { denBaseUrl, activatedAt: "renderer", denApiBaseUrl: OTHER },
  };
}

test("same-origin activation uses the canonical origin and main-process timestamp", async () => {
  const { set, requests, writes, activated } = setup();
  const next = await set(request("https://OPENWORK.example.com:443/api/den", `${WEB}/workspace`));
  assert.deepEqual(next.enterpriseActivation, { activatedAt: NOW, denBaseUrl: WEB });
  assert.notEqual(next.apiBaseUrl, OTHER);
  assert.deepEqual(activated, [next]);
  assert.equal(writes[0].length, 2);
  assert.equal(requests.length, 1);
  const [{ url, init }] = requests;
  assert.equal(url, `${WEB}/api/runtime-config`);
  assert.deepEqual(init.headers, { Accept: "application/json" });
  assert.equal(init.method, "GET");
  assert.equal(init.redirect, "error");
  assert.ok(init.signal instanceof AbortSignal);
});

test("initial activation binds only the verified split API origin", async () => {
  const { set } = setup({ runtime: () => Response.json({ denApiUrl: `${API}/api/den` }) });
  const next = await set(request());
  assert.deepEqual(next.enterpriseActivation, { activatedAt: NOW, denBaseUrl: WEB, denApiBaseUrl: API });
  assert.equal(next.apiBaseUrl, API);
});

const runtimeFailures = {
  "aborted request": () => { throw new DOMException("Timed out", "TimeoutError"); },
  "redirect rejection": () => { throw new TypeError("Redirect not allowed"); },
  "network failure": () => { throw new TypeError("Network failure"); },
  "HTTP 407": () => new Response(null, { status: 407 }),
  "HTTP 500": () => new Response(null, { status: 500 }),
  "relative URL": () => Response.json({ denApiUrl: "/api/den" }),
  "invalid JSON": () => new Response("{"),
  "oversized body": () => new Response(JSON.stringify({ denApiUrl: API, padding: "x".repeat(64 * 1024) })),
  "unrelated origin": () => Response.json({ denApiUrl: "https://other.example.net" }),
  "wrong port": () => Response.json({ denApiUrl: `${API}:8443` }),
  "credentials": () => Response.json({ denApiUrl: "https://user:pass@api.openwork.example.com" }),
  "query": () => Response.json({ denApiUrl: `${API}/?` }),
  "fragment": () => Response.json({ denApiUrl: `${API}/#` }),
};
for (const [label, runtime] of Object.entries(runtimeFailures)) {
  test(`activation succeeds without a split API origin on ${label}`, async () => {
    const { set, activated } = setup({ runtime });
    const next = await set(request());
    assert.deepEqual(next.enterpriseActivation, { activatedAt: NOW, denBaseUrl: WEB });
    assert.deepEqual(activated, [next]);
  });
}

test("invalid or mismatched web origins cannot activate or fetch runtime config", async () => {
  const { set, requests, activated, writes } = setup();
  for (const args of [request(WEB, OTHER), request(`https://user@openwork.example.com`), request(`${WEB}/?`),
    request(`${WEB}/#`), request(WEB, `${WEB}/?x=y`), request("http://127.0.0.1:3005", "http://127.0.0.1:3005")]) {
    assert.equal((await set(args)).enterpriseActivation, undefined);
  }
  assert.ok(writes.every((args) => args.length === 1));
  assert.deepEqual(requests, []);
  assert.deepEqual(activated, []);
});

test("only loopback HTTP is accepted in dev mode", async () => {
  const { set, requests } = setup({ isDevMode: true });
  const nonLoopback = "http://openwork.example.com:3005";
  assert.equal((await set(request(nonLoopback, nonLoopback))).enterpriseActivation, undefined);
  const loopback = "http://127.0.0.1:3005";
  const next = await set(request(loopback, loopback));
  assert.equal(next.enterpriseActivation.denBaseUrl, loopback);
  assert.deepEqual(requests.map(({ url }) => url), [`${loopback}/api/runtime-config`]);
});

test("existing web and API bindings are immutable over renderer IPC", async () => {
  const enterpriseActivation = { ...EXISTING, denApiBaseUrl: API };
  const { set, requests, writes, activated } = setup({ previous: { enterpriseActivation } });
  assert.deepEqual((await set(request(OTHER, OTHER))).enterpriseActivation, enterpriseActivation);
  assert.deepEqual((await set(request())).enterpriseActivation, enterpriseActivation);
  assert.deepEqual(writes.map((args) => args.length), [1, 1]);
  assert.deepEqual(requests, []);
  assert.deepEqual(activated, []);
});

test("matching activation backfills the split origin once, even with concurrent writes", async () => {
  const { set, requests, writes, activated } = setup({
    previous: { enterpriseActivation: EXISTING },
    runtime: () => Response.json({ denApiUrl: API }),
  });
  assert.deepEqual((await set(request(OTHER, OTHER))).enterpriseActivation, EXISTING);
  const [first, second] = await Promise.all([set(request()), set(request())]);
  for (const next of [first, second]) {
    assert.deepEqual(next.enterpriseActivation, { ...EXISTING, denApiBaseUrl: API });
  }
  assert.deepEqual(writes.map((args) => args.length), [1, 2, 1]);
  assert.equal(requests.length, 1);
  assert.deepEqual(activated, []);
});

test("a same-origin deployment attempts backfill only once across sequential writes", async () => {
  const { set, requests, writes } = setup({ previous: { enterpriseActivation: EXISTING } });
  assert.deepEqual((await set(request())).enterpriseActivation, EXISTING);
  assert.deepEqual((await set(request("https://OPENWORK.example.com:443/api/den"))).enterpriseActivation, EXISTING);
  assert.equal(requests.length, 1);
  assert.deepEqual(writes.map((args) => args.length), [1, 1]);
});

test("a stalled response body is canceled at the deadline without blocking subsequent writes", { timeout: 1_000 }, async () => {
  let reads = 0;
  let canceled = false;
  let released = false;
  const { set, requests, writes, activated } = setup({
    runtimeConfigTimeoutMs: 20,
    runtime: () => ({
      ok: true,
      body: {
        getReader: () => ({
          read: () => { reads++; return new Promise(() => {}); },
          cancel: async () => { canceled = true; },
          releaseLock: () => { released = true; },
        }),
      },
    }),
  });
  const [next, subsequent] = await Promise.all([set(request()), set({ baseUrl: WEB, requireSignin: true })]);
  const expected = { activatedAt: NOW, denBaseUrl: WEB };
  assert.deepEqual(next.enterpriseActivation, expected);
  assert.deepEqual(subsequent.enterpriseActivation, expected);
  assert.deepEqual(activated, [next]);
  assert.deepEqual(writes.map((args) => args.length), [2, 1]);
  assert.equal(reads, 1);
  assert.equal(requests[0].init.signal.aborted, true);
  assert.equal(canceled, true);
  assert.equal(released, true);
});

test("renderer cannot disable the activation requirement", async () => {
  const { set, requests, activated } = setup();
  const next = await set({ baseUrl: WEB, requireActivation: false });
  assert.equal(next.requireActivation, true);
  assert.equal(next.enterpriseActivation, undefined);
  assert.deepEqual(requests, []);
  assert.deepEqual(activated, []);
});
