import { expect, test } from "vitest";
import { buildManagedProviderConfig } from "@openwork/types/managed-provider-config";
import { CATALOG_FAST_VARIANT } from "@openwork/types/cloud-model-fast";
import { mapRuntimeProvidersToV2Specs } from "../src/engine-v2-preview.ts";
import { modelCompatibility, renderOpencodeV2Config, type OpencodeV2ModelSpec } from "../src/managed-opencode-v2.ts";

const packages = [
  ["@ai-sdk/anthropic", "@opencode/ai/providers/anthropic"],
  ["@ai-sdk/google-vertex/anthropic", "@opencode/ai/providers/google-vertex/messages"],
  ["@ai-sdk/amazon-bedrock", "@opencode/ai/providers/amazon-bedrock"],
];

function renderedModel(pkg: string, config: Record<string, unknown>, id = "gwm_binding") {
  const rendered = renderOpencodeV2Config({
    skills: [],
    providers: [{ id: "ipr_binding", name: "Provider", apiKey: "synthetic-key", package: pkg, models: [{ id, name: "Model", config }] }],
  });
  return JSON.parse(JSON.stringify(rendered)).providers.ipr_binding.models[id];
}

for (const [npm, pkg] of packages) {
  for (const upstreamModelId of [
    "claude-fable-5-2", "claude-mythos-5-1", "claude-mythos-5-2", "claude-fable-5-1",
    "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-6",
    "global.anthropic.claude-opus-5-5", "us.anthropic.claude-fable-5-2",
    "claude-fable-5-2@20261101", "anthropic/CLAUDE-MYTHOS-5.1:0",
    "claude-opus-5-1-20260724", "global.anthropic.claude-opus-5-5-20260901-v1:0",
  ]) {
    test(`${pkg} carries ${upstreamModelId} through managed config and rendering`, () => {
      const provider = buildManagedProviderConfig({
        providerId: "ipr_binding", name: "Provider", source: "cloud",
        providerConfig: { npm, options: { baseURL: "https://gateway.example/v1", apiKey: "synthetic-key" } },
        models: [{ id: "gwm_binding", name: "Model", upstreamModelId, config: { id: "gwm_binding" } }],
      });
      expect(provider.models?.gwm_binding?.canonical_model_id).toBe(upstreamModelId);
      const model = renderedModel(pkg, provider.models?.gwm_binding ?? {});
      expect(model).toMatchObject({ modelID: "gwm_binding", compatibility: { supportsThinkingBlockBinding: true } });
      expect(model).not.toHaveProperty("package");
    });
  }
  for (const canonical_model_id of [
    "claude-opus-5", "claude-opus-5-0", "claude-sonnet-4-6", "claude-opus-4-6", "gpt-6", "gemini-3.5-flash",
    "not-claude-opus-5-5", "claude-opus-5-123", "claude-opus-5-20260724", "anthropic.claude-opus-5-20260724-v1:0",
  ]) {
    test(`${pkg} does not infer binding controls for ${canonical_model_id}`, () => {
      expect(renderedModel(pkg, { id: "gwm_binding", canonical_model_id })).not.toHaveProperty("compatibility");
    });
  }
}

test("Gateway Anthropic retains upstream identity through runtime mapping and rendering", () => {
  const provider = buildManagedProviderConfig({
    providerId: "ipr_binding", name: "Provider", source: "cloud",
    providerConfig: { npm: "@ai-sdk/anthropic", options: { baseURL: "https://gateway.example/v1", apiKey: "synthetic-key" } },
    models: [{ id: "gwm_binding", name: "Model", upstreamModelId: "claude-fable-5-2", config: { id: "gwm_binding" } }],
  });
  const mapped = mapRuntimeProvidersToV2Specs({ ipr_binding: provider });
  expect(mapped.skippedProviders).toEqual([]);
  expect(mapped.specs[0]?.package).toBe("@opencode/ai/providers/anthropic");
  const rendered = JSON.parse(JSON.stringify(renderOpencodeV2Config({ skills: [], providers: mapped.specs })));
  expect(rendered.providers.ipr_binding.models.gwm_binding).toMatchObject({
    modelID: "gwm_binding", compatibility: { supportsThinkingBlockBinding: true },
  });
});

for (const npm of ["@ai-sdk/google-vertex/anthropic", "@ai-sdk/amazon-bedrock"]) {
  for (const id of ["local", "ipr_binding"]) {
    for (const options of [{}, { apiKey: "synthetic-key" }, { baseURL: "" }, { baseURL: "   " }]) {
      test(`${npm} ${id} without an explicit baseURL remains unsupported (${JSON.stringify(options)})`, () => {
        const mapped = mapRuntimeProvidersToV2Specs({ [id]: { npm, options } }, new Map(), new Map(), new Set([id]));
        expect(mapped.specs).toEqual([]);
        expect(mapped.skippedProviders).toEqual([{ id, reason: "unsupported" }]);
      });
    }
  }
}

for (const { id, npm, options, api } of [
  { id: "local", npm: "@ai-sdk/amazon-bedrock", options: { baseURL: "https://proxy.example/v1", apiKey: "synthetic-key" } },
  { id: "ipr_binding", npm: "@ai-sdk/amazon-bedrock", options: {}, api: "https://gateway.example/v1" },
  { id: "ipr_binding", npm: "@ai-sdk/amazon-bedrock", options: { baseURL: "https://gateway.example/v1", apiKey: "synthetic-key" } },
  { id: "local", npm: "@ai-sdk/google-vertex/anthropic", options: { baseURL: "https://proxy.example/v1", apiKey: "synthetic-key" } },
  { id: "ipr_binding", npm: "@ai-sdk/google-vertex/anthropic", options: { baseURL: "https://gateway.example/v1", apiKey: "synthetic-key" } },
]) {
  test(`${npm} ${id} cannot bypass static package restrictions through ${"baseURL" in options ? "baseURL" : "api"}`, () => {
    const mapped = mapRuntimeProvidersToV2Specs({ [id]: { npm, options, api } }, new Map(), new Map(), new Set([id]));
    expect(mapped.specs).toEqual([]);
    expect(mapped.skippedProviders).toEqual([{ id, reason: "unsupported" }]);
  });
}

test("managed config does not invent a canonical id when config.id is already the opaque model id", () => {
  const provider = buildManagedProviderConfig({
    providerId: "ipr_binding", name: "Provider", source: "cloud", providerConfig: { npm: "@ai-sdk/anthropic" },
    models: [
      { id: "gwm_missing", name: "Missing upstream", config: { id: "gwm_missing" } },
      { id: "gwm_null", name: "Null upstream", upstreamModelId: null, config: { id: "gwm_null" } },
    ],
  });
  for (const model of Object.values(provider.models ?? {})) expect(model).not.toHaveProperty("canonical_model_id");
});

test("managed config retains canonical fallback ids and declared compatibility", () => {
  const compatibility = { supportsThinkingBlockBinding: false, cacheFormat: "anthropic", requireReasoning: true };
  const provider = buildManagedProviderConfig({
    providerId: "ipr_binding", name: "Provider", source: "cloud", providerConfig: { npm: "@ai-sdk/anthropic" },
    models: [
      { id: "gwm_canonical", name: "Canonical", config: { canonical_model_id: "claude-fable-5-2", compatibility } },
      { id: "gwm_config", name: "Config", config: { id: "claude-mythos-5-1" } },
      { id: "gwm_upstream", name: "Upstream", upstreamModelId: "claude-opus-5", config: { canonical_model_id: "claude-fable-5-2" } },
    ],
  });
  expect(provider.models?.gwm_canonical?.compatibility).toEqual(compatibility);
  expect(provider.models?.gwm_config?.canonical_model_id).toBe("claude-mythos-5-1");
  expect(provider.models?.gwm_upstream?.canonical_model_id).toBe("claude-opus-5");
  const models: OpencodeV2ModelSpec[] = Object.entries(provider.models ?? {}).map(([id, config]) => ({ id, name: id, config }));
  const rendered = JSON.parse(JSON.stringify(renderOpencodeV2Config({
    skills: [], providers: [{ id: "ipr_binding", name: "Provider", apiKey: "synthetic-key", package: "@opencode/ai/providers/anthropic", models }],
  })));
  expect(rendered.providers.ipr_binding.models.gwm_canonical.compatibility).toEqual(compatibility);
  expect(rendered.providers.ipr_binding.models.gwm_config.compatibility).toEqual({ supportsThinkingBlockBinding: true });
  expect(rendered.providers.ipr_binding.models.gwm_upstream).not.toHaveProperty("compatibility");
});

test("static rendering keeps provider routing, variants and compatibility unchanged by per-model npm overrides", () => {
  const config = {
    id: "gwm_binding", canonical_model_id: "claude-fable-5-2",
    variants: { [CATALOG_FAST_VARIANT]: { disabled: true, openworkNativeFast: 1, reasoningEfforts: ["high"] } },
  };
  for (const pkg of [...packages.map(([, pkg]) => pkg), "@opencode/ai/providers/openai-compatible", "@opencode/ai/providers/openai"]) {
    const baseline = renderedModel(pkg, config);
    expect(baseline).not.toHaveProperty("package");
    for (const npm of [...packages.map(([npm]) => npm), "@ai-sdk/openai-compatible", "@ai-sdk/amazon-bedrock/mantle"]) {
      expect(renderedModel(pkg, { ...config, provider: { npm } })).toEqual(baseline);
    }
  }
});

test("declared compatibility keys survive inference and explicit true/false win", () => {
  for (const [, pkg] of packages) {
    for (const supportsThinkingBlockBinding of [false, true]) {
      const compatibility = { supportsThinkingBlockBinding, cacheFormat: "anthropic", streamUsage: false };
      expect(renderedModel(pkg, { canonical_model_id: "claude-fable-5-2", compatibility }).compatibility).toEqual(compatibility);
    }
    const compatibility = { cacheFormat: "anthropic", requireReasoning: true };
    expect(renderedModel(pkg, { canonical_model_id: "claude-fable-5-2", compatibility }).compatibility)
      .toEqual({ ...compatibility, supportsThinkingBlockBinding: true });
    expect(compatibility).toEqual({ cacheFormat: "anthropic", requireReasoning: true });
  }
});

test("fallback identity and unsupported packages follow the same binding rules", () => {
  const expected = { supportsThinkingBlockBinding: true };
  expect(modelCompatibility({ id: "claude-fable-5-2" }, "gwm_binding", packages[0][1])).toEqual(expected);
  expect(modelCompatibility({}, "claude-fable-5-2", packages[0][1])).toEqual(expected);
  for (const pkg of ["@opencode/ai/providers/openai-compatible", "@opencode/ai/providers/openai", "@opencode/ai/providers/google"]) {
    expect(modelCompatibility({ id: "gwm_binding", canonical_model_id: "claude-fable-5-2" }, "gwm_binding", pkg)).toBeUndefined();
  }
  expect(renderedModel("@opencode/ai/providers/openai-compatible", { id: "claude-fable-5-2" }).compatibility)
    .toEqual({ cacheFormat: "anthropic" });
});
