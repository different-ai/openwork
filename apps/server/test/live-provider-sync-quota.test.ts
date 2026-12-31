import assert from "node:assert/strict";
import { test } from "node:test";
import plugin from "../src/opencode-plugins/openwork-gateway-quota-v2.js";
import { renderOpencodeV2Config } from "../src/managed-opencode-v2.js";
import { GATEWAY_USAGE_LIMIT_ERROR_CODE } from "@openwork/types/den/gateway-usage-limits";

type Event = { model: { providerID: string }; request: Request; response: Response };
const id = "ipr_fixture";
const base = `https://gateway.example.invalid/api/v1/providers/${id}`;
function quota() {
  return Response.json({ error: { code: GATEWAY_USAGE_LIMIT_ERROR_CODE, source: "openwork_gateway", type: "usage_limit_error",
    message: "You have reached your AI Gateway usage limit." } }, { status: 429, headers: { "X-OpenWork-Error-Code": GATEWAY_USAGE_LIMIT_ERROR_CODE, "X-OpenWork-Usage-State": "blocked", "Retry-After": "60" } });
}

test("live-only gateway catalogs retain quota handling without static provider definitions", () => {
  const rendered = renderOpencodeV2Config({ providers: [], skills: [], desktopSession: "http://127.0.0.1:1234/session",
    providerSyncPluginDirectory: "/fixture/sync", gatewayQuotaPluginDirectory: "/fixture/quota" });
  assert.deepEqual(rendered.providers, {});
  assert.ok(JSON.stringify(rendered).includes('"liveProviders":true'));
  const off = renderOpencodeV2Config({ providers: [], skills: [], gatewayQuotaPluginDirectory: "/fixture/quota" });
  assert.equal(off.plugins, undefined, "an unmanaged empty catalog omits unused quota registration");
});

for (const live of [false, true]) test(`${live ? "plugin-injected" : "legacy materialized"} gateways receive the same no-retry response`, async () => {
  const callbacks: Array<(event: Event) => Promise<void>> = [];
  let currentBase = base;
  let disposed = 0;
  const cleanup = await plugin.setup({
    options: live ? { liveProviders: true } : { providers: { [id]: base } },
    provider: { get: async () => ({ settings: { baseURL: currentBase } }) },
    session: { hook: async (_name, callback) => { callbacks.push(callback); return { dispose: async () => { disposed++; } }; } },
  });
  assert.equal(callbacks.length, 1);
  const event = { model: { providerID: id }, request: new Request(`${base}/chat/completions`), response: quota() };
  await callbacks[0]?.(event);
  assert.equal(event.response.headers.get("x-should-retry"), "false");
  assert.equal(event.response.headers.get("retry-after"), "60");
  assert.equal((await event.response.json()).error.code, GATEWAY_USAGE_LIMIT_ERROR_CODE);
  const foreign = { model: { providerID: id }, request: new Request("https://elsewhere.example.invalid/chat/completions"), response: quota() };
  await callbacks[0]?.(foreign);
  assert.equal(foreign.response.headers.get("x-should-retry"), null, "a foreign response cannot acquire the gateway marker");
  if (live) {
    currentBase = `https://replacement.example.invalid/api/v1/providers/${id}`;
    const changed = { model: { providerID: id }, request: new Request(`${currentBase}/chat/completions`), response: quota() };
    await callbacks[0]?.(changed);
    assert.equal(changed.response.headers.get("x-should-retry"), "false", "the hook follows refreshed native settings, not a second catalog snapshot");
    const old = { model: { providerID: id }, request: new Request(`${base}/chat/completions`), response: quota() };
    await callbacks[0]?.(old);
    assert.equal(old.response.headers.get("x-should-retry"), null);
  }
  await cleanup();
  assert.equal(disposed, 1);
});

test("Groq token rejection stops a single empty-history compaction on the same model", async () => {
  const hooks = new Map<string, (event: unknown) => Promise<void>>();
  const config = renderOpencodeV2Config({ providers: [], skills: [], desktopSession: "http://127.0.0.1:1234/session",
    providerSyncPluginDirectory: "/fixture/sync", gatewayQuotaPluginDirectory: "/fixture/quota" });
  const options = config.plugins?.find(entry => entry.package.endsWith("/quota"))?.options;
  assert.ok(options);
  const cleanup = await plugin.setup({
    options, session: { hook: async (name, callback) => {
      hooks.set(name, callback);
      return { dispose: async () => { hooks.delete(name); } };
    } },
  });
  const model = { providerID: "groq", id: "chat" };
  const request = new Request("https://api.groq.com/openai/v1/chat/completions");
  const event = { sessionID: "one", model, request };
  const user = { role: "user" };
  async function reject(status = 413, code = "rate_limit_exceeded", providerID = "groq") {
    const response = Response.json({ error: { code, message: "private details" } }, { status });
    await hooks.get("http.response")?.({ ...event, model: { ...model, providerID }, kind: "primary", response });
    assert.equal(response.bodyUsed, false);
  }
  async function compact(messages = [user], sessionID = "one", target = model) {
    const attempt: typeof event & { kind: string; response?: Response } = { ...event, sessionID, model: target, kind: "compaction" };
    await hooks.get("compaction")?.({ ...attempt, messages });
    await hooks.get("http.request")?.(attempt);
    return attempt.response;
  }
  await reject();
  assert.equal(await compact([user], "other"), undefined);
  const denied = await compact();
  assert.equal(denied?.status, 413);
  const result = await denied.json();
  assert.equal(result.error.code, "rate_limit_exceeded");
  assert.doesNotMatch(JSON.stringify(result), /private details/);
  assert.equal(await compact(), undefined);
  for (const status of [400, 429, 500]) {
    await reject(status);
    assert.equal(await compact(), undefined);
  }
  await reject(413, "context_length_exceeded");
  assert.equal(await compact(), undefined);
  await reject(413, "rate_limit_exceeded", "custom");
  assert.equal(await compact(), undefined);
  await reject();
  assert.equal(await compact([user, { role: "assistant" }, user]), undefined);
  await reject();
  assert.equal(await compact([user], "one", { ...model, id: "another" }), undefined);
  await reject();
  await hooks.get("http.request")?.({ ...event, kind: "primary" });
  assert.equal(await compact(), undefined);
  await cleanup();
  assert.equal(hooks.size, 0);
});
