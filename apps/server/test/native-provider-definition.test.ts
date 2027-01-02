import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { mapRuntimeProvidersToV2Specs, userConfigProviders } from "../src/engine-v2-preview.js";
import { readUserConfigProviders } from "../src/opencode-v2-local-auth.js";

const root = await mkdtemp(join(tmpdir(), "openwork-native-provider-"));
after(() => rm(root, { recursive: true, force: true }));

async function configured(config: unknown) {
  const path = join(root, "opencode.json");
  await writeFile(path, JSON.stringify(config));
  return readUserConfigProviders(path);
}

async function specsFor(config: unknown, keys = new Map<string, string>()) {
  const file = await configured(config);
  const { definitions } = await userConfigProviders({}, null, new Map(), keys, new Map(), async () => file, {});
  return mapRuntimeProvidersToV2Specs(definitions, new Map(), keys, new Set(Object.keys(definitions)));
}

const models = {
  "fast-1": { name: "Fast 1", capabilities: { tools: true, input: ["text", "image"], output: ["text"] }, limit: { context: 64_000, output: 8_000 } },
};
const native = { name: "Team gateway", package: "aisdk:@ai-sdk/openai-compatible", settings: { baseURL: "https://models.example.test/v1", apiKey: "inline-key" }, models };
const legacy = {
  name: "Team gateway", npm: "@ai-sdk/openai-compatible", options: { baseURL: "https://models.example.test/v1", apiKey: "inline-key" },
  models: { "fast-1": { name: "Fast 1", tool_call: true, modalities: { input: ["text", "image"], output: ["text"] }, limit: { context: 64_000, output: 8_000 } } },
};

test("a provider written in the engine's own format is mirrored like the older format", async () => {
  const fromNative = await specsFor({ providers: { team: native } });
  assert.deepEqual(fromNative, await specsFor({ provider: { team: legacy } }));
  assert.equal(fromNative.specs[0]?.apiKey, "inline-key");
  assert.deepEqual(fromNative.specs[0]?.models.map((model) => model.id), ["fast-1"]);
});

test("a provider without an inline key uses the saved one", async () => {
  const settings = { baseURL: native.settings.baseURL };
  const { specs } = await specsFor({ providers: { team: { ...native, settings } } }, new Map([["team", "saved-key"]]));
  assert.equal(specs[0]?.apiKey, "saved-key");
});

test("both formats can live in one file, and the engine's own format wins for the same provider", async () => {
  const { providers } = await configured({ provider: { team: legacy, other: legacy }, providers: { team: { ...native, name: "Renamed" } } });
  assert.deepEqual(Object.keys(providers).sort(), ["other", "team"]);
  assert.equal(providers.team?.name, "Renamed");
});

test("engine packages, model settings and variants keep their meaning", async () => {
  const { providers } = await configured({ providers: { team: {
    package: "@opencode/ai/providers/anthropic",
    headers: { "x-team": "docs" },
    models: { deep: { modelID: "deep-2", settings: { effort: "high" }, variants: [{ id: "max", settings: { effort: "max" } }], disabled: true } },
  } } });
  assert.deepEqual(providers.team, {
    npm: "@ai-sdk/anthropic",
    options: { headers: { "x-team": "docs" } },
    models: { deep: { id: "deep-2", options: { effort: "high" }, variants: { max: { effort: "max" } }, status: "deprecated" } },
  });
});
