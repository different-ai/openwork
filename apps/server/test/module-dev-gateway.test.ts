import assert from "node:assert/strict";
import { test } from "node:test";
import { mapRuntimeProvidersToV2Specs } from "../src/engine-v2-preview.js";
import { renderOpencodeV2Config } from "../src/managed-opencode-v2.js";
import { takePreviewProviders } from "../src/module-dev-gateway.js";

const origin = "http://127.0.0.1:49159";
const token = "local-relay-fixture_".padEnd(43, "z");
const selected = {
  provider: "ipr_b", model: "gwm_tall", name: "Tall", providerName: "Test B",
  npm: "@ai-sdk/google", context: 65_536, output: 4_096,
};
const chosen = { provider: selected.provider, model: selected.model };
const relay = { origin, token, models: [selected], chosen };

function environment(input: unknown = relay): NodeJS.ProcessEnv {
  return {
    VITE_OPENWORK_MODULES_DEV: "1", VITE_OPENWORK_MODULES_ACCOUNT: "current", OPENWORK_DEV_MODE: "1", OPENWORK_REMOTE_ACCESS: "0", OPENWORK_HOST: "127.0.0.1",
    OPENWORK_DEV_MODULE_GATEWAY: JSON.stringify(input),
  };
}

function rejects(env: NodeJS.ProcessEnv, message = "Invalid local Gateway configuration. Restart the reviewed preview.") {
  assert.throws(() => takePreviewProviders(env), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, message);
    assert.equal(error.cause, undefined);
    assert.ok(!String(error.stack).includes(token));
    return true;
  });
  assert.ok(!Object.hasOwn(env, "OPENWORK_DEV_MODULE_GATEWAY"));
}

test("a regular server has no transient providers and a preview consumes its configuration once", () => {
  assert.deepEqual(takePreviewProviders({ OPENWORK_HOST: "0.0.0.0" }), {});
  const env = environment();
  assert.deepEqual(Object.keys(takePreviewProviders(env)), ["preview-ipr_b"]);
  assert.ok(!Object.hasOwn(env, "OPENWORK_DEV_MODULE_GATEWAY"));
  assert.deepEqual(takePreviewProviders(env), {});
});

test("the relay needs explicit development mode, local-only access and an IPv4 loopback listener", () => {
  for (const override of [
    { OPENWORK_DEV_MODE: undefined }, { OPENWORK_DEV_MODE: "0" },
    { VITE_OPENWORK_MODULES_DEV: undefined }, { VITE_OPENWORK_MODULES_ACCOUNT: undefined }, { VITE_OPENWORK_MODULES_ACCOUNT: "other" },
    { OPENWORK_REMOTE_ACCESS: undefined }, { OPENWORK_REMOTE_ACCESS: "1" },
    { OPENWORK_HOST: undefined }, { OPENWORK_HOST: "0.0.0.0" }, { OPENWORK_HOST: "localhost" },
  ]) {
    rejects({ ...environment(), ...override }, "Account previews need an isolated local OpenWork server.");
  }
});

test("only an exact unprivileged local relay origin is accepted", () => {
  for (const address of [
    "http://localhost:8000", "https://127.0.0.1:8000", "http://127.0.0.2:8000", "http://[::1]:8000",
    "http://127.0.0.1", "http://127.0.0.1:1023", "http://127.0.0.1:65536",
    "http://127.0.0.1.example:8000", "http://" + token + "@127.0.0.1:8000",
    origin + "/", origin + "/route", origin + "?key=" + token, origin + "#fragment",
  ]) rejects(environment({ ...relay, origin: address }));
});

test("invalid JSON, unknown fields and unusable relay keys fail with sanitized errors", () => {
  rejects({ ...environment(), OPENWORK_DEV_MODULE_GATEWAY: "{" + token });
  rejects(environment({ ...relay, key: token }));
  for (const key of [undefined, token.slice(1), token + "x", token.slice(1) + "/", 123]) {
    rejects(environment({ ...relay, token: key }));
  }
});

test("a selection must identify a granted pair and provider definitions must be unambiguous", () => {
  const other = { ...selected, provider: "ipr_a", model: "gwm_small" };
  rejects(environment({ ...relay, models: [] }));
  rejects(environment({ ...relay, models: [selected, other], chosen: { ...chosen, model: other.model } }));
  rejects(environment({ ...relay, chosen: { ...chosen, name: selected.name } }));
  rejects(environment({ ...relay, models: [selected, selected] }));
  rejects(environment({ ...relay, models: [selected, { ...selected, model: "gwm_second", npm: "@ai-sdk/anthropic" }] }));
  rejects(environment({ ...relay, models: Array.from({ length: 2049 }, (_, index) => (
    index === 0 ? selected : { ...selected, model: "gwm_" + index }
  )) }));
});

test("one malformed grant rejects the entire preview without forwarding provider options", () => {
  for (const patch of [
    { provider: "ipr_bad/path" }, { model: "upstream-model" }, { name: "" }, { providerName: "a".repeat(513) },
    { context: 0 }, { output: -1 }, { output: 1.5 }, { npm: "@ai-sdk/azure" }, { options: { apiKey: token } },
  ]) rejects(environment({ ...relay, models: [selected, { ...selected, model: "gwm_other", ...patch }] }));
});

test("the selected provider and model lead the local inventory, preserving opaque aliases and limits", () => {
  const first = { ...selected, provider: "ipr_a", providerName: "Test A" };
  const small = { ...selected, model: "gwm_small", name: "Small", output: undefined };
  const providers = takePreviewProviders(environment({ ...relay, models: [first, small, selected] }));
  assert.deepEqual(Object.keys(providers), ["preview-ipr_b", "preview-ipr_a"]);
  const provider = providers["preview-ipr_b"];
  assert.deepEqual(Object.keys(provider.models), ["gwm_tall", "gwm_small"]);
  assert.deepEqual(provider, {
    name: "Test B · OpenWork Gateway", npm: selected.npm,
    options: { baseURL: origin + "/providers/ipr_b", apiKey: token },
    models: {
      gwm_tall: { name: "Tall", tool_call: true, limit: { context: 65_536, output: 4_096 } },
      gwm_small: { name: "Small", tool_call: true },
    },
  });
});

test("the four preview protocols reach the native engine with relay-only keys and scoped model metadata", () => {
  for (const protocol of ["openai", "openai-compatible", "anthropic", "google"]) {
    const models = [{ ...selected, npm: "@ai-sdk/" + protocol }];
    const providers = takePreviewProviders(environment({ ...relay, models }));
    const ids = new Set(Object.keys(providers));
    const localKeys = new Map([["preview-ipr_b", "unrelated-local-key"]]);
    const mapped = mapRuntimeProvidersToV2Specs(providers, new Map(), localKeys, new Set(), ids);
    assert.deepEqual(mapped.skippedProviders, []);
    assert.equal(mapped.specs.length, 1);
    const config = renderOpencodeV2Config({ providers: mapped.specs, skills: [] });
    assert.partialDeepStrictEqual(config, {
      providers: {
        "preview-ipr_b": {
          name: "Test B · OpenWork Gateway", package: "@opencode/ai/providers/" + protocol,
          settings: { apiKey: token, baseURL: origin + "/providers/ipr_b" },
          models: { gwm_tall: { name: "Tall", capabilities: { tools: true }, limit: { context: 65_536, output: 4_096 } } },
        },
      },
    });
    assert.ok(!JSON.stringify(config).includes("unrelated-local-key"));
    assert.ok(!JSON.stringify(mapped.specs[0].models).includes(token));
  }
});

test("neither a preview-like name nor a configured provider enables the preview-only Google mapping", () => {
  const providers = takePreviewProviders(environment());
  const id = "preview-ipr_b";
  const mapped = mapRuntimeProvidersToV2Specs(providers, new Map(), new Map(), new Set([id]), new Set(["preview-ipr_other"]));
  assert.deepEqual(mapped.skippedProviders, [{ id, reason: "unsupported" }]);
  assert.deepEqual(mapped.specs, []);
});
