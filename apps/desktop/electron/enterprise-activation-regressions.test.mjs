import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { persistConnectLinkBranding } from "./connect-link-branding.mjs";
import { createDesktopBootstrapSetter } from "./desktop-bootstrap-ipc.mjs";
import {
  desktopActivationRequired,
  ENTERPRISE_DESKTOP_DISTRIBUTION,
  PUBLIC_DESKTOP_DISTRIBUTION,
} from "./desktop-distribution.mjs";
import { createWorkspaceStore } from "./workspace-store.mjs";

const A = "https://first.example.com";
const B = "https://second.example.com";
const B_API = "https://api.second.example.com";
const C = "https://connect.example.com";
const C_API = "https://api.connect.example.com";
const X = "https://settings.example.com";
const NOW = "2026-12-08T12:00:00.000Z";
const EXISTING = "2026-12-01T12:00:00.000Z";
const ENTERPRISE = ENTERPRISE_DESKTOP_DISTRIBUTION;

async function setup(t, {
  distribution = ENTERPRISE,
  fetcher = async (url) => Response.json({ denApiUrl: new URL(url).origin }),
  confirmActivation = async () => ({ status: "approved" }),
  onActivated = async () => {},
} = {}) {
  const dir = await mkdtemp(join(tmpdir(), "openwork-activation-regressions-"));
  const file = join(dir, "desktop-bootstrap.json");
  const previousPath = process.env.OPENWORK_DESKTOP_BOOTSTRAP_PATH;
  process.env.OPENWORK_DESKTOP_BOOTSTRAP_PATH = file;
  t.after(async () => {
    if (previousPath === undefined) delete process.env.OPENWORK_DESKTOP_BOOTSTRAP_PATH;
    else process.env.OPENWORK_DESKTOP_BOOTSTRAP_PATH = previousPath;
    await rm(dir, { recursive: true, force: true });
  });

  const store = createWorkspaceStore({ app: { getPath: () => dir }, defaultRequireSignin: true });
  const setter = createDesktopBootstrapSetter({
    store,
    fetcher,
    distribution,
    now: () => new Date(NOW),
    isDevMode: false,
    onActivated,
    desktopActivationRequired,
    confirmActivation,
  });
  const readFileConfig = async () => JSON.parse(await readFile(file, "utf8"));
  return { file, store, setter, readFileConfig };
}

function activationRequest(baseUrl) {
  return { baseUrl, requireSignin: true, enterpriseActivation: { denBaseUrl: baseUrl, activatedAt: EXISTING } };
}

test("Cancelling the link keeps an Enterprise install locked", async (t) => {
  const confirmActivation = t.mock.fn(async () => ({ status: "declined" }));
  const { file, store, setter, readFileConfig } = await setup(t, { confirmActivation });
  const initial = JSON.stringify({ baseUrl: A, requireSignin: true });
  await writeFile(file, initial);
  assert.equal(desktopActivationRequired(ENTERPRISE, store.readDesktopBootstrapConfigSync()), true);

  await assert.rejects(setter(activationRequest(B)), { code: "activation_declined" });

  assert.deepEqual(confirmActivation.mock.calls.map(({ arguments: args }) => args), [[{ origin: B, apiOrigin: null, previousOrigin: null, previousApiOrigin: null, reason: "initial" }]]);
  assert.equal(await readFile(file, "utf8"), initial);
  assert.equal((await readFileConfig()).enterpriseActivation, undefined);
  assert.equal(desktopActivationRequired(ENTERPRISE, store.readDesktopBootstrapConfigSync()), true);
});

test("Switching servers after sign-in moves activation to the new server", async (t) => {
  const confirmActivation = t.mock.fn(async () => ({ status: "approved" }));
  const onActivated = t.mock.fn(async () => {});
  const { store, setter, readFileConfig } = await setup(t, {
    confirmActivation,
    onActivated,
    fetcher: async () => Response.json({ denApiUrl: B_API }),
  });
  await store.setDesktopBootstrapConfig({ baseUrl: A, requireSignin: true }, { activatedAt: EXISTING, denBaseUrl: A });
  assert.equal(desktopActivationRequired(ENTERPRISE, store.readDesktopBootstrapConfigSync()), false);

  await setter(activationRequest(B));

  const config = await readFileConfig();
  assert.equal(config.baseUrl, B);
  assert.equal(config.apiBaseUrl, B_API);
  assert.deepEqual(config.enterpriseActivation, { activatedAt: NOW, denBaseUrl: B, denApiBaseUrl: B_API });
  assert.deepEqual(confirmActivation.mock.calls.map(({ arguments: args }) => args), [[{ origin: B, apiOrigin: B_API, previousOrigin: A, previousApiOrigin: null, reason: "server_switch" }]]);
  assert.equal(onActivated.mock.callCount(), 0);
});

test("Opening browser sign-in does not unlock a public build that requires activation", async (t) => {
  const distribution = PUBLIC_DESKTOP_DISTRIBUTION;
  const { store, setter, readFileConfig } = await setup(t, { distribution });
  await store.setDesktopBootstrapConfig({ baseUrl: A, requireActivation: true });
  assert.equal(desktopActivationRequired(distribution, store.readDesktopBootstrapConfigSync()), true);

  await setter({ baseUrl: A, requireSignin: true });

  const config = await readFileConfig();
  assert.equal(config.requireSignin, true);
  assert.equal(config.requireActivation, true);
  assert.equal(config.enterpriseActivation, undefined);
  assert.equal(desktopActivationRequired(distribution, store.readDesktopBootstrapConfigSync()), true);
});

function deferRuntimeConfig() {
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  return {
    fetcher: () => {
      started.resolve();
      return response.promise;
    },
    async runExclusiveDuringActivation(setter, operation) {
      const rendererWrite = setter(activationRequest(X));
      let queued;
      try {
        await Promise.race([
          started.promise,
          rendererWrite.then(() => assert.fail("Activation saved without looking up runtime config")),
        ]);
        queued = setter.runExclusive(operation);
        response.resolve(Response.json({ denApiUrl: X }));
        await Promise.all([rendererWrite, queued]);
      } finally {
        response.resolve(Response.json({ denApiUrl: X }));
        await Promise.allSettled([rendererWrite, queued]);
      }
    },
  };
}

test("A Connect link accepted while settings are saving keeps its server and branding", { timeout: 5_000 }, async (t) => {
  const runtime = deferRuntimeConfig();
  const { store, setter, readFileConfig } = await setup(t, { fetcher: runtime.fetcher });
  const brandAppName = "Connect Desktop";

  await runtime.runExclusiveDuringActivation(setter, async () => {
    assert.equal(store.readDesktopBootstrapConfigSync().enterpriseActivation?.denBaseUrl, X);
    return persistConnectLinkBranding({
      den: { baseUrl: C, apiBaseUrl: C_API },
      brand: { appName: brandAppName },
      requireSignin: true,
    }, {
      persistBootstrap: (config, activation) => store.setDesktopBootstrapConfig(config, activation),
      applyBrandIconUrl: async () => {},
      activatedAt: EXISTING,
    });
  });

  const config = await readFileConfig();
  assert.equal(config.baseUrl, C);
  assert.equal(config.brandAppName, brandAppName);
  assert.equal(config.apiBaseUrl, C_API);
  assert.deepEqual(config.enterpriseActivation, { activatedAt: EXISTING, denBaseUrl: C, denApiBaseUrl: C_API });
});

test("Clearing settings during activation does not bring back the server connection", { timeout: 5_000 }, async (t) => {
  const runtime = deferRuntimeConfig();
  const { file, store, setter } = await setup(t, { fetcher: runtime.fetcher });

  await runtime.runExclusiveDuringActivation(setter, async () => {
    assert.equal(store.readDesktopBootstrapConfigSync().enterpriseActivation?.denBaseUrl, X);
    return store.clearDesktopBootstrapConfig();
  });

  await assert.rejects(readFile(file, "utf8"), { code: "ENOENT" });
  assert.equal(desktopActivationRequired(ENTERPRISE, store.readDesktopBootstrapConfigSync()), true);
});
