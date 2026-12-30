import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createKeylessModels, keylessModels } from "../src/keyless-models.js";
import { KEYLESS_ANONYMOUS_KEY, KEYLESS_MODELS_URL, KEYLESS_PROVIDER_ID } from "../src/keyless-provider.js";
import { OpenWorkKeylessDefault } from "../src/opencode-plugins/openwork-keyless-default.js";
import { readGlobalRuntimeOpencodeConfig, runtimeProviderMap, writeManagedDesktopPolicy } from "../src/runtime-opencode-config-store.js";
import type { ServerConfig } from "../src/types.js";
import { closeWorkspaceKvStoreForTests } from "../src/workspace-kv-store.js";

const free = {
  id: "particle-ai/particle-1:free", name: "Maker: Writer (free)", isFree: true, pricing: { prompt: "0", completion: "0" }, context_length: 256_000,
  top_provider: { max_completion_tokens: 32_000 }, architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] }, supported_parameters: ["tools", "max_tokens"],
};

async function setup(context: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "keyless-models-"));
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "token", hostToken: "host", approval: { mode: "auto", timeoutMs: 1 }, corsOrigins: [],
    workspaces: [], authorizedRoots: [], readOnly: false, startedAt: 0, tokenSource: "cli", hostTokenSource: "cli",
    logFormat: "pretty", logRequests: false, configPath: join(directory, "server.json"),
  };
  context.after(async () => {
    await closeWorkspaceKvStoreForTests(config);
    await rm(directory, { recursive: true, force: true, maxRetries: 5 });
  });
  const saved = async () => runtimeProviderMap(await readGlobalRuntimeOpencodeConfig(config))[KEYLESS_PROVIDER_ID];
  return { config, saved };
}

test("only the chosen free models are offered, and only while they stay free", () => {
  const offered = (entry: object) => Object.keys(keylessModels({ data: [entry, "broken"] }));
  assert.deepEqual(offered(free), [free.id]);
  assert.deepEqual(offered({ ...free, id: "maker/another:free" }), []);
  assert.deepEqual(offered({ ...free, isFree: false }), []);
  assert.deepEqual(offered({ ...free, pricing: { prompt: "0", completion: "0.01" } }), []);
  assert.deepEqual(offered({ ...free, supported_parameters: ["max_tokens"] }), []);
  assert.deepEqual(offered({ ...free, architecture: { input_modalities: ["text"], output_modalities: ["image"] } }), []);
  assert.deepEqual(keylessModels({ data: [free] })[free.id], {
    name: "Maker: Writer", tool_call: true, attachment: true, cost: { input: 0, output: 0 },
    limit: { context: 256_000, output: 32_000 }, modalities: { input: ["text", "image"], output: ["text"] },
  });
});

test("the free models use the provider's anonymous access and survive a list that cannot be read", async (context) => {
  const { config, saved } = await setup(context);
  let changes = 0;
  let catalog: unknown = { data: [free] };
  const errors: string[] = [];
  const keyless = createKeylessModels({ config, environment: {}, onChange: () => { changes++; }, onError: (message) => errors.push(message),
    readCatalog: async () => { if (catalog instanceof Error) throw catalog; return catalog; } });
  assert.equal(await keyless.setEnabled(true), true);
  context.after(() => keyless.stop());
  const provider = await saved();
  assert.deepEqual(provider?.options, { baseURL: KEYLESS_MODELS_URL, apiKey: KEYLESS_ANONYMOUS_KEY });
  assert.equal(await keyless.refresh(), false);
  assert.equal(changes, 1);

  catalog = new Error("offline");
  assert.equal(await keyless.refresh(), false);
  catalog = { unexpected: true };
  assert.equal(await keyless.refresh(), false);
  assert.equal(errors.length, 2);
  assert.deepEqual(await saved(), provider);
});

test("nothing is read until the feature is on, and turning it off removes the models", async (context) => {
  const { config, saved } = await setup(context);
  let reads = 0;
  const keyless = createKeylessModels({ config, environment: {}, onChange: () => undefined, readCatalog: async () => { reads++; return { data: [free] }; } });
  context.after(() => keyless.stop());
  assert.equal(await keyless.refresh(), false);
  assert.equal(await keyless.setEnabled(false), false);
  assert.equal(reads, 0);
  assert.equal(await saved(), undefined);

  assert.equal(await keyless.setEnabled(true), true);
  assert.equal(await keyless.setEnabled(true), false);
  assert.ok(await saved());
  assert.equal(await keyless.setEnabled(false), true);
  assert.equal(await saved(), undefined);
  assert.equal(reads, 1);
});

test("a restart keeps the saved models until the app says whether the feature is on", async (context) => {
  const { config, saved } = await setup(context);
  const options = { config, environment: {}, onChange: () => undefined, readCatalog: async () => ({ data: [free] }) };
  const before = createKeylessModels(options);
  await before.setEnabled(true);
  before.stop();
  const after = createKeylessModels(options);
  context.after(() => after.stop());
  await after.refresh();
  assert.ok(await saved());
  await after.setEnabled(false);
  assert.equal(await saved(), undefined);
});

test("an organization that chooses its providers, or a computer that turned hosted models off, does not get them", async (context) => {
  const { config, saved } = await setup(context);
  const offer = async (environment: NodeJS.ProcessEnv) => {
    const keyless = createKeylessModels({ config, environment, onChange: () => undefined, readCatalog: async () => ({ data: [free] }) });
    await keyless.setEnabled(true);
    keyless.stop();
  };
  await offer({});
  assert.ok(await saved());
  await offer({ OPENWORK_DISABLE_HOSTED_MODELS: "1" });
  assert.equal(await saved(), undefined);

  await offer({});
  assert.ok(await saved());
  await writeManagedDesktopPolicy(config, { allowCustomProviders: false });
  await offer({});
  assert.equal(await saved(), undefined);
});

test("work that names no model never lands on a free model by itself", async () => {
  const settle = async (config: { model?: string; provider?: Record<string, unknown>; disabled_providers?: string[] }) => {
    await (await OpenWorkKeylessDefault()).config(config);
    return { first: Object.keys(config.provider ?? {})[0], model: config.model };
  };
  const provider = { [KEYLESS_PROVIDER_ID]: {}, "openwork-free": {} };
  assert.deepEqual(await settle({ provider }), { first: "openwork-free", model: undefined });
  assert.deepEqual(await settle({ provider, disabled_providers: ["openwork-free"] }), { first: "openwork-free", model: "openwork-free/openai/gpt-6-luna" });
  assert.deepEqual(await settle({ provider: { [KEYLESS_PROVIDER_ID]: {} } }), { first: KEYLESS_PROVIDER_ID, model: "openwork-free/openai/gpt-6-luna" });
  assert.equal((await settle({ provider, model: "team/writer" })).model, "team/writer");
  assert.deepEqual(await settle({ provider: { team: {} } }), { first: "team", model: undefined });
});
