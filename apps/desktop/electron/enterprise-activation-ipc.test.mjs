import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createDesktopBootstrapSetter } from "./desktop-bootstrap-ipc.mjs";
import { desktopActivationRequired, PUBLIC_DESKTOP_DISTRIBUTION } from "./desktop-distribution.mjs";
import { createWorkspaceStore } from "./workspace-store.mjs";

const WEB = "https://openwork.example.com";
const API = "https://api.openwork.example.com";
const OTHER = "https://other.example.net";
const OTHER_API = "https://api.other.example.net";
const SPLIT_WEB = "https://console.example.test";
const SPLIT_API = "https://api-console.example.test";
const NOW = "2026-12-08T12:00:00.000Z";
const EXISTING = { activatedAt: "2026-12-01T12:00:00.000Z", denBaseUrl: `${WEB}/` };
const LOCKED_DISTRIBUTION = { flavor: "cloud", requireActivation: true };

function setup({
  previous = {},
  store,
  runtime = () => Response.json({ denApiUrl: WEB }),
  isDevMode = false,
  runtimeConfigTimeoutMs,
  distribution = LOCKED_DISTRIBUTION,
  confirmActivation = async () => true,
  now = () => new Date(NOW),
} = {}) {
  let config = previous;
  const requests = [];
  const writes = [];
  const activated = [];
  const confirmations = [];
  const set = createDesktopBootstrapSetter({
    store: store ?? {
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
    distribution,
    now,
    isDevMode,
    onActivated: async (next) => { activated.push(next); },
    desktopActivationRequired,
    confirmActivation: (input) => {
      confirmations.push(input);
      return confirmActivation(input);
    },
    runtimeConfigTimeoutMs,
  });
  return { set, requests, writes, activated, confirmations };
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
  const { set, requests, writes, activated, confirmations } = setup();
  const next = await set(request("https://OPENWORK.example.com:443/api/den", `${WEB}/workspace`));
  assert.deepEqual(next.enterpriseActivation, { activatedAt: NOW, denBaseUrl: WEB });
  assert.deepEqual(confirmations, [{ origin: WEB, previousOrigin: null }]);
  assert.notEqual(next.apiBaseUrl, OTHER);
  assert.deepEqual(activated, [next]);
  assert.equal(writes[0].length, 2);
  assert.equal(requests.length, 1);
  const [{ url, init }] = requests;
  assert.equal(url, `${WEB}/api/runtime-config`);
  assert.deepEqual(init.headers, { Accept: "application/json" });
  assert.equal(init.method, "GET");
  assert.equal(init.redirect, "error");
  assert.equal(init.credentials, "omit");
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

test("unchanged or mismatched activation requests keep existing bindings without confirmation", async () => {
  const enterpriseActivation = { ...EXISTING, denApiBaseUrl: API };
  const { set, requests, writes, activated, confirmations } = setup({ previous: { enterpriseActivation } });
  assert.deepEqual((await set(request(OTHER, WEB))).enterpriseActivation, enterpriseActivation);
  assert.deepEqual((await set(request())).enterpriseActivation, enterpriseActivation);
  assert.deepEqual(writes.map((args) => args.length), [1, 1]);
  assert.deepEqual(requests, []);
  assert.deepEqual(activated, []);
  assert.deepEqual(confirmations, []);
});

test("a confirmed rebind records the new origin and does not run first-activation hooks", async () => {
  const { set, requests, activated, confirmations } = setup({
    previous: { baseUrl: WEB, apiBaseUrl: API, enterpriseActivation: { ...EXISTING, denApiBaseUrl: API } },
    runtime: () => Response.json({ denApiUrl: OTHER_API }),
  });
  const next = await set(request(`${OTHER}/workspace`, OTHER));
  assert.equal(next.baseUrl, OTHER);
  assert.equal(next.apiBaseUrl, OTHER_API);
  assert.deepEqual(next.enterpriseActivation, { activatedAt: NOW, denBaseUrl: OTHER, denApiBaseUrl: OTHER_API });
  assert.deepEqual(confirmations, [{ origin: OTHER, previousOrigin: WEB }]);
  assert.deepEqual(requests.map(({ url }) => url), [`${OTHER}/api/runtime-config`]);
  assert.deepEqual(activated, []);
});

test("matching activation backfills the split origin once, even with concurrent writes", async () => {
  const { set, requests, writes, activated, confirmations } = setup({
    previous: { enterpriseActivation: EXISTING },
    runtime: () => Response.json({ denApiUrl: API }),
  });
  assert.deepEqual((await set(request(OTHER, WEB))).enterpriseActivation, EXISTING);
  const [first, second] = await Promise.all([set(request()), set(request())]);
  for (const next of [first, second]) {
    assert.deepEqual(next.enterpriseActivation, { ...EXISTING, denApiBaseUrl: API });
  }
  assert.deepEqual(writes.map((args) => args.length), [1, 2, 1]);
  assert.equal(requests.length, 1);
  assert.deepEqual(activated, []);
  assert.deepEqual(confirmations, []);
});

for (const failure of ["request failure", "no split origin"]) {
  test(`a write after the retry window can backfill after ${failure}`, async () => {
    let attempts = 0;
    let clock = Date.parse(NOW);
    const { set, requests, writes } = setup({
      now: () => new Date(clock),
      previous: { enterpriseActivation: EXISTING },
      runtime: () => {
        if (++attempts > 1) return Response.json({ denApiUrl: API });
        if (failure === "request failure") throw new TypeError("Network failure");
        return Response.json({ denApiUrl: WEB });
      },
    });
    assert.deepEqual((await set(request())).enterpriseActivation, EXISTING);
    assert.equal(requests.length, 1);
    assert.deepEqual((await set(request())).enterpriseActivation, EXISTING);
    assert.equal(requests.length, 1);
    clock += 10 * 60_000;
    assert.deepEqual((await set(request())).enterpriseActivation, { ...EXISTING, denApiBaseUrl: API });
    assert.equal(requests.length, 2);
    assert.deepEqual(writes.map((args) => args.length), [1, 1, 2]);
  });
}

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

test("an omitted or non-boolean requireActivation preserves the stored policy on public builds", async () => {
  const { set } = setup({
    previous: { baseUrl: WEB, requireActivation: true },
    distribution: PUBLIC_DESKTOP_DISTRIBUTION,
  });
  for (const policy of [{}, { requireActivation: null }]) {
    const next = await set({ baseUrl: WEB, requireSignin: true, ...policy });
    assert.equal(next.requireActivation, true);
    assert.equal(desktopActivationRequired(PUBLIC_DESKTOP_DISTRIBUTION, next), true);
  }
});

test("declined activation writes nothing", async () => {
  const { set, writes, activated, confirmations } = setup({ confirmActivation: async () => false });
  await assert.rejects(set(request()), { code: "activation_declined" });
  assert.deepEqual(confirmations, [{ origin: WEB, previousOrigin: null }]);
  assert.deepEqual(writes, []);
  assert.deepEqual(activated, []);
});

async function setupWorkspaceStore(t) {
  const dir = await mkdtemp(join(tmpdir(), "openwork-activation-"));
  const previousPath = process.env.OPENWORK_DESKTOP_BOOTSTRAP_PATH;
  process.env.OPENWORK_DESKTOP_BOOTSTRAP_PATH = join(dir, "desktop-bootstrap.json");
  t.after(async () => {
    if (previousPath === undefined) delete process.env.OPENWORK_DESKTOP_BOOTSTRAP_PATH;
    else process.env.OPENWORK_DESKTOP_BOOTSTRAP_PATH = previousPath;
    await rm(dir, { recursive: true, force: true });
  });
  return createWorkspaceStore({ app: { getPath: () => dir }, defaultRequireSignin: true });
}

test("a confirmed activation persists the advertised sibling API, not the renderer's API", async (t) => {
  const store = await setupWorkspaceStore(t);
  const { set, confirmations, requests } = setup({
    store,
    runtime: () => Response.json({ denApiUrl: `${SPLIT_API}/api/den` }),
  });
  const next = await set(request(SPLIT_WEB, SPLIT_WEB));
  const activation = { activatedAt: NOW, denBaseUrl: SPLIT_WEB, denApiBaseUrl: SPLIT_API };
  assert.deepEqual(next.enterpriseActivation, activation);
  assert.equal(next.apiBaseUrl, SPLIT_API);
  assert.deepEqual(store.readDesktopBootstrapConfigSync().enterpriseActivation, activation);
  assert.deepEqual(store.readDesktopBootstrapConfigSync().apiBaseUrl, SPLIT_API);
  assert.deepEqual(confirmations, [{ origin: SPLIT_WEB, apiOrigin: SPLIT_API, previousOrigin: null, requireInteractive: true }]);
  assert.deepEqual(requests.map(({ url }) => url), [`${SPLIT_WEB}/api/runtime-config`]);
});

test("declining a sibling API confirmation leaves the bootstrap untouched", async (t) => {
  const store = await setupWorkspaceStore(t);
  const previous = store.readDesktopBootstrapConfigSync();
  const { set, confirmations } = setup({
    store,
    runtime: () => Response.json({ denApiUrl: SPLIT_API }),
    confirmActivation: async () => false,
  });
  await assert.rejects(set(request(SPLIT_WEB, SPLIT_WEB)), { code: "activation_declined" });
  assert.deepEqual(confirmations, [{ origin: SPLIT_WEB, apiOrigin: SPLIT_API, previousOrigin: null, requireInteractive: true }]);
  assert.deepEqual(store.readDesktopBootstrapConfigSync(), previous);
});

test("runtime config timeout preserves the provisioned API for the same server without trusting it", async (t) => {
  const store = await setupWorkspaceStore(t);
  const apiBaseUrl = `${SPLIT_API}/api/den`;
  await store.setDesktopBootstrapConfig({ baseUrl: SPLIT_WEB, apiBaseUrl, requireSignin: true });
  const { set } = setup({ store, runtimeConfigTimeoutMs: 20, runtime: () => new Promise(() => {}) });
  await set(request(SPLIT_WEB, SPLIT_WEB));
  const persisted = store.readDesktopBootstrapConfigSync();
  assert.equal(persisted.apiBaseUrl, apiBaseUrl);
  assert.deepEqual(persisted.enterpriseActivation, { activatedAt: NOW, denBaseUrl: SPLIT_WEB });
});

test("a requested API for the same configured server remains a routing setting only", async () => {
  const { set } = setup({ previous: { baseUrl: SPLIT_WEB } });
  const next = await set({ ...request(SPLIT_WEB, SPLIT_WEB), apiBaseUrl: SPLIT_API });
  assert.equal(next.apiBaseUrl, SPLIT_API);
  assert.deepEqual(next.enterpriseActivation, { activatedAt: NOW, denBaseUrl: SPLIT_WEB });
});

test("an unrelated API requested by the renderer is not a routing fallback", async () => {
  const { set } = setup({ previous: { baseUrl: SPLIT_WEB } });
  const next = await set(request(SPLIT_WEB, SPLIT_WEB));
  assert.equal(next.apiBaseUrl, null);
  assert.deepEqual(next.enterpriseActivation, { activatedAt: NOW, denBaseUrl: SPLIT_WEB });
});

test("a server switch with no verified API clears the old routing setting even if carried in the request", async (t) => {
  const store = await setupWorkspaceStore(t);
  await store.setDesktopBootstrapConfig({ baseUrl: WEB, apiBaseUrl: API }, { ...EXISTING, denApiBaseUrl: API });
  const { set } = setup({ store, runtime: () => Response.json({ denApiUrl: OTHER }) });
  const next = await set({ ...request(OTHER, OTHER), apiBaseUrl: API });
  assert.equal(next.apiBaseUrl, undefined);
  assert.deepEqual(next.enterpriseActivation, { activatedAt: NOW, denBaseUrl: OTHER });
  assert.equal(store.readDesktopBootstrapConfigSync().apiBaseUrl, undefined);
});

test("a staged base URL change cannot preserve routing from a different activated server", async () => {
  const { set } = setup({
    previous: { baseUrl: SPLIT_WEB, apiBaseUrl: API, enterpriseActivation: { ...EXISTING, denApiBaseUrl: API } },
    runtime: () => new Response(null, { status: 503 }),
  });
  const next = await set({ ...request(SPLIT_WEB, SPLIT_WEB), apiBaseUrl: API });
  assert.equal(next.apiBaseUrl, null);
  assert.deepEqual(next.enterpriseActivation, { activatedAt: NOW, denBaseUrl: SPLIT_WEB });
});

for (const [label, web, api] of [
  ["different server on the same parent domain", SPLIT_WEB, "https://other.example.test"],
  ["lookalike sibling", SPLIT_WEB, `${SPLIT_API}.invalid`],
  ["different port", SPLIT_WEB, `${SPLIT_API}:8443`],
  ["HTTP downgrade", SPLIT_WEB, "http://api-console.example.test"],
  ["single-label parent", "https://console.test", "https://api-console.test"],
  ["trailing dots on both hosts", `${SPLIT_WEB}.`, `${SPLIT_API}.`],
  ["trailing dot on the API host", SPLIT_WEB, `${SPLIT_API}.`],
]) {
  test(`a runtime-config API with ${label} does not bind`, async () => {
    const { set, confirmations } = setup({ runtime: () => Response.json({ denApiUrl: api }) });
    const next = await set(request(web, web));
    assert.deepEqual(next.enterpriseActivation, { activatedAt: NOW, denBaseUrl: web });
    assert.deepEqual(confirmations, [{ origin: web, previousOrigin: null }]);
    assert.equal(next.apiBaseUrl, null);
  });
}

test("uppercase sibling hostnames are canonicalized before confirmation and persistence", async () => {
  const { set, confirmations, requests } = setup({
    runtime: () => Response.json({ denApiUrl: "https://API-CONSOLE.EXAMPLE.TEST" }),
  });
  const web = "https://CONSOLE.EXAMPLE.TEST";
  const next = await set(request(web, web));
  assert.deepEqual(next.enterpriseActivation, { activatedAt: NOW, denBaseUrl: SPLIT_WEB, denApiBaseUrl: SPLIT_API });
  assert.deepEqual(confirmations, [{ origin: SPLIT_WEB, apiOrigin: SPLIT_API, previousOrigin: null, requireInteractive: true }]);
  assert.deepEqual(requests.map(({ url }) => url), [`${SPLIT_WEB}/api/runtime-config`]);
});

test("a sibling API advertised after the runtime-config deadline is not bound", { timeout: 1_000 }, async () => {
  const response = Promise.withResolvers();
  const { set, requests, confirmations, writes } = setup({
    runtime: () => response.promise,
    runtimeConfigTimeoutMs: 20,
  });
  const next = await set(request(SPLIT_WEB, SPLIT_WEB));
  assert.equal(requests[0].init.signal.aborted, true);
  response.resolve(Response.json({ denApiUrl: SPLIT_API }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(next.enterpriseActivation, { activatedAt: NOW, denBaseUrl: SPLIT_WEB });
  assert.deepEqual(confirmations, [{ origin: SPLIT_WEB, previousOrigin: null }]);
  assert.equal(writes.length, 1);
});

const WEB_ONLY_ACTIVATION = { ...EXISTING, denBaseUrl: `${SPLIT_WEB}/` };
const SIBLING_BACKFILL_PROMPT = { origin: SPLIT_WEB, apiOrigin: SPLIT_API, previousOrigin: SPLIT_WEB, requireInteractive: true };

test("an upgraded web-only seat confirms and persists the sibling API without reactivating", async (t) => {
  const store = await setupWorkspaceStore(t);
  await store.setDesktopBootstrapConfig({ baseUrl: SPLIT_WEB }, WEB_ONLY_ACTIVATION);
  const { set, requests, confirmations, activated } = setup({
    store,
    runtime: () => Response.json({ denApiUrl: SPLIT_API }),
  });
  const payload = request(SPLIT_WEB, SPLIT_WEB);
  const [first, second] = await Promise.all([set(payload), set(payload)]);
  const activation = { ...WEB_ONLY_ACTIVATION, denApiBaseUrl: SPLIT_API };
  for (const config of [first, second, store.readDesktopBootstrapConfigSync()]) {
    assert.deepEqual(config.enterpriseActivation, activation);
    assert.equal(config.apiBaseUrl, SPLIT_API);
  }
  assert.deepEqual(confirmations, [SIBLING_BACKFILL_PROMPT]);
  assert.equal(requests.length, 1);
  assert.deepEqual(activated, []);
});

test("declining sibling backfill leaves activation unchanged and throttles repeat prompts", async () => {
  let clock = Date.parse(NOW);
  const previous = { baseUrl: SPLIT_WEB, enterpriseActivation: WEB_ONLY_ACTIVATION };
  const { set, requests, confirmations, writes } = setup({
    previous,
    now: () => new Date(clock),
    runtime: () => Response.json({ denApiUrl: SPLIT_API }),
    confirmActivation: async () => {
      clock += 11 * 60_000; // A dialog can be open longer than the retry window.
      return false;
    },
  });
  const payload = request(SPLIT_WEB, SPLIT_WEB);
  assert.deepEqual(await set(payload), previous);
  assert.deepEqual(writes, []);
  assert.deepEqual((await set(payload)).enterpriseActivation, WEB_ONLY_ACTIVATION);
  assert.deepEqual(confirmations, [SIBLING_BACKFILL_PROMPT]);
  assert.equal(requests.length, 1);

  clock += 10 * 60_000;
  assert.deepEqual((await set(payload)).enterpriseActivation, WEB_ONLY_ACTIVATION);
  assert.deepEqual(confirmations, [SIBLING_BACKFILL_PROMPT, SIBLING_BACKFILL_PROMPT]);
  assert.equal(requests.length, 2);
});

test("confirming sibling backfill cannot overwrite a store change made during the dialog", async (t) => {
  const store = await setupWorkspaceStore(t);
  await store.setDesktopBootstrapConfig({ baseUrl: SPLIT_WEB }, WEB_ONLY_ACTIVATION);
  const { set } = setup({
    store,
    runtime: () => Response.json({ denApiUrl: SPLIT_API }),
    confirmActivation: async () => {
      await store.clearDesktopBootstrapConfig();
      return true;
    },
  });
  const next = await set(request(SPLIT_WEB, SPLIT_WEB));
  assert.equal(next.enterpriseActivation, undefined);
  assert.equal(next.fromFile, false);
  assert.deepEqual(store.readDesktopBootstrapConfigSync(), next);
});

test("a store change during runtime-config survives and runExclusive waits behind the setter", async (t) => {
  const store = await setupWorkspaceStore(t);
  const started = Promise.withResolvers();
  const runtime = Promise.withResolvers();
  const { set, confirmations } = setup({
    store,
    runtime: () => {
      started.resolve();
      return runtime.promise;
    },
  });
  const pending = set(request());
  await started.promise;

  let queuedSaw;
  const exclusive = set.runExclusive(async () => {
    queuedSaw = store.readDesktopBootstrapConfigSync();
    return store.setDesktopBootstrapConfig({ ...queuedSaw, brandAppName: "Queued Desktop" });
  });
  const activation = { activatedAt: NOW, denBaseUrl: OTHER, denApiBaseUrl: OTHER_API };
  await store.setDesktopBootstrapConfig({ baseUrl: OTHER, apiBaseUrl: OTHER_API, brandAppName: "New Desktop" }, activation);
  const concurrent = store.readDesktopBootstrapConfigSync();
  assert.equal(queuedSaw, undefined);
  runtime.resolve(Response.json({ denApiUrl: API }));

  assert.deepEqual(await pending, concurrent);
  const next = await exclusive;
  assert.deepEqual(queuedSaw, concurrent);
  assert.deepEqual(confirmations, []);
  assert.equal(next.brandAppName, "Queued Desktop");
  assert.equal(next.baseUrl, OTHER);
  assert.equal(next.apiBaseUrl, OTHER_API);
  assert.deepEqual(next.enterpriseActivation, activation);
  assert.deepEqual(store.readDesktopBootstrapConfigSync(), { ...next, fromFile: true });
});

test("a clear during confirmation cannot restore an old activation", async (t) => {
  const store = await setupWorkspaceStore(t);
  await store.setDesktopBootstrapConfig({ baseUrl: WEB }, EXISTING);
  const started = Promise.withResolvers();
  const confirmation = Promise.withResolvers();
  const { set } = setup({
    store,
    runtime: () => Response.json({ denApiUrl: OTHER_API }),
    confirmActivation: () => {
      started.resolve();
      return confirmation.promise;
    },
  });
  const pending = set(request(OTHER, OTHER));
  await started.promise;
  await store.clearDesktopBootstrapConfig();
  const cleared = store.readDesktopBootstrapConfigSync();
  confirmation.resolve(true);
  assert.deepEqual(await pending, cleared);
  assert.deepEqual(store.readDesktopBootstrapConfigSync(), cleared);
  assert.equal(cleared.fromFile, false);
});

test("runExclusive propagates an error and later settings writes still run", async () => {
  const { set } = setup();
  const failure = new Error("Write failed");
  const exclusive = set.runExclusive(async () => { throw failure; });
  const pending = set(request());
  await assert.rejects(exclusive, (error) => error === failure);
  assert.deepEqual((await pending).enterpriseActivation, { activatedAt: NOW, denBaseUrl: WEB });
  assert.equal(await set.runExclusive(async () => "done"), "done");
});

function storeChangedDuringConfirmation(answer) {
  let config = {};
  const writes = [];
  const store = {
    readDesktopBootstrapConfigSync: () => config,
    setDesktopBootstrapConfig: async (...args) => {
      writes.push(args);
      config = { ...args[0], enterpriseActivation: args[1] ?? config.enterpriseActivation };
      return config;
    },
  };
  const { set } = setup({
    store,
    runtime: () => new Response(null, { status: 404 }),
    confirmActivation: async () => {
      config = { baseUrl: OTHER, brandAppName: "Managed by IT" };
      return answer;
    },
  });
  return { set, writes, current: () => config };
}

test("Cancel is still reported when settings change while the dialog is open", async () => {
  const { set, writes, current } = storeChangedDuringConfirmation(false);
  await assert.rejects(set(request()), { code: "activation_declined" });
  assert.deepEqual(writes, []);
  assert.deepEqual(current(), { baseUrl: OTHER, brandAppName: "Managed by IT" });
});

test("a settings change made while the dialog is open is not overwritten", async () => {
  const { set, writes, current } = storeChangedDuringConfirmation(true);
  const next = await set(request());
  assert.deepEqual(writes, []);
  assert.deepEqual(next, { baseUrl: OTHER, brandAppName: "Managed by IT" });
  assert.deepEqual(current(), next);
});
