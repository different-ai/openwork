import assert from "node:assert/strict";
import { test } from "node:test";
import { APICallError } from "@ai-sdk/provider";
import { GATEWAY_EARLY_BUDGET_HEADER, GATEWAY_EARLY_UPSTREAM_READY, PROVIDER_BUDGET_ERROR_CODE, PROVIDER_BUDGET_ERROR_MESSAGE } from "@openwork/types/den/inference";
import { gatewayQuotaResponse } from "../src/gateway-quota.js";
import { OpenWorkGatewayQuota } from "../src/opencode-plugins/openwork-gateway-quota.js";
import quotaV2 from "../src/opencode-plugins/openwork-gateway-quota-v2.js";

const id = "ipr_fixture";
const base = `https://gateway.example.invalid/api/v1/providers/${id}`;
const url = `${base}/chat/completions`;
const streamHeaders = { "content-type": "text/event-stream", [GATEWAY_EARLY_BUDGET_HEADER]: "1" };
const denial = { error: { code: PROVIDER_BUDGET_ERROR_CODE, source: "openwork_gateway", type: "usage_limit_error", message: PROVIDER_BUDGET_ERROR_MESSAGE } };
const denialFrame = `event: error\ndata: ${JSON.stringify(denial)}\n\n`;
const encoder = new TextEncoder();

function budgetJson() {
  return Response.json(denial, { status: 429, headers: {
    "x-openwork-error-code": PROVIDER_BUDGET_ERROR_CODE, "x-openwork-usage-state": "blocked", "x-should-retry": "false",
  } });
}

function early(prefix: string, delay = 0) {
  return new Response(new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(encoder.encode(": processing\n\n"));
    const finish = () => { controller.enqueue(encoder.encode(prefix)); controller.close(); };
    if (delay) setTimeout(finish, delay);
    else finish();
  } }), { headers: streamHeaders });
}

async function installedV1(): Promise<(request: Request) => Promise<Response>> {
  const config = { provider: { [id]: { options: { baseURL: base, fetch: undefined as unknown } } } };
  await (await OpenWorkGatewayQuota()).config(config);
  const fetcher = config.provider[id].options.fetch;
  assert.ok(typeof fetcher === "function");
  return (request) => Promise.resolve(fetcher(request));
}

type Hook = (event: { model: { providerID: string }; request: Request; response: Response }) => Promise<void>;
async function installedV2(upstream: (request: Request) => Promise<Response>) {
  const hooks: Hook[] = [];
  const close = await quotaV2.setup({
    options: { providers: { [id]: base } },
    session: { hook: async (_name, hook) => { hooks.push(hook); return { dispose: async () => {} }; } },
  });
  return { close, fetcher: async (request: Request) => {
    const event = { model: { providerID: id }, request, response: await upstream(request) };
    assert.equal(hooks.length, 1);
    await hooks[0]?.(event);
    return event.response;
  } };
}

for (const adapter of ["V1", "V2"] as const) {
  for (const scenario of ["json", "early", "delayed", "throughput", "attached"] as const) {
    test(`${adapter} quota adapter: ${scenario}`, async (t) => {
      if (scenario === "delayed") t.mock.timers.enable({ apis: ["setTimeout"] });
      let attempts = 0;
      const upstream = async () => {
        attempts++;
        if (scenario === "json") return budgetJson();
        if (scenario === "early") return early(denialFrame);
        if (scenario === "delayed") return early(denialFrame, 61_000);
        if (scenario === "attached") return early(`${GATEWAY_EARLY_UPSTREAM_READY}\n\n${denialFrame}`);
        return Response.json({ error: { type: "RateLimitError" } }, { status: attempts === 1 ? 429 : 200, headers: { "retry-after": "3" } });
      };
      const original = globalThis.fetch;
      t.after(() => { globalThis.fetch = original; });
      globalThis.fetch = Object.assign(upstream, { preconnect: original.preconnect });
      const v2 = adapter === "V2" ? await installedV2(upstream) : null;
      if (v2) t.after(v2.close);
      const fetcher = v2?.fetcher ?? await installedV1();
      // Exercise the same boundary each engine uses to decide whether to make another attempt.
      const run = async () => {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const response = await fetcher(new Request(url));
            if (response.status === 429 && response.headers.get("x-should-retry") !== "false") {
              assert.equal(response.headers.get("retry-after"), "3");
              await response.body?.cancel();
              continue;
            }
            return { status: response.status, headers: response.headers, text: await response.text(), retryable: response.headers.get("x-should-retry") !== "false" };
          } catch (error) {
            if (!APICallError.isInstance(error) || error.isRetryable) throw error;
            return { status: error.statusCode, headers: new Headers(error.responseHeaders), text: error.responseBody ?? "", retryable: error.isRetryable };
          }
        }
        throw new Error("The retry did not produce a response");
      };
      const pending = run();
      if (scenario === "delayed") {
        await new Promise<void>((resolve) => setImmediate(resolve));
        t.mock.timers.tick(60_001);
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.equal(attempts, 1);
        t.mock.timers.tick(999);
      }
      const result = await pending;
      assert.equal(attempts, scenario === "throughput" ? 2 : 1);
      if (scenario === "throughput" || scenario === "attached") {
        assert.equal(result.status, 200);
        assert.equal(result.headers.get("x-openwork-error-code"), null);
        if (scenario === "attached") assert.match(result.text, /openwork upstream ready/);
      } else {
        assert.equal(result.status, 429);
        assert.equal(result.retryable, false);
        assert.equal(result.headers.get("x-openwork-error-code"), PROVIDER_BUDGET_ERROR_CODE);
        assert.deepEqual(JSON.parse(result.text), denial);
        assert.doesNotMatch(result.text, /\d|rate.?limit|too many requests/i);
      }
    });
  }
}

test("aborting an early stream cancels the inspection clone", async () => {
  const abort = new AbortController();
  const response = new Response(new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(encoder.encode(": processing\n\n"));
  } }), { headers: streamHeaders });
  const inspection = gatewayQuotaResponse(new URL(base), new URL(url), response, abort.signal);
  await Promise.resolve();
  abort.abort();
  assert.equal(await inspection, null);
  await response.body?.cancel();
});

test("only trusted, bounded pre-attach frames can deny a request", async () => {
  const overLine = `: ${"x".repeat(16_384)}\n\n`;
  const overPrefix = `: ${"x".repeat(8192)}\n\n`.repeat(256);
  for (const prefix of [overLine + denialFrame, overPrefix + denialFrame, `data: ${JSON.stringify(denial)}\n\n`]) {
    const response = early(prefix);
    assert.equal(await gatewayQuotaResponse(new URL(base), new URL(url), response), null);
    await response.body?.cancel();
  }
  assert.equal(await gatewayQuotaResponse(new URL(base), new URL("https://elsewhere.example.invalid/chat/completions"), budgetJson()), null);
});

for (const adapter of ["V1", "V2"] as const) {
  for (const scenario of ["json", "early", "delayed", "throughput"] as const) {
    test(`${adapter} transport through the AI SDK retry engine: ${scenario}`, { timeout: 3000 }, async (t) => {
      const [{ generateText }, { MockLanguageModelV3 }, { proxyV2ProviderInference }] = await Promise.all([
        import("ai"), import("ai/test"), import("../src/opencode-v2-inference-proxy.js"),
      ]);
      if (scenario === "delayed") t.mock.timers.enable({ apis: ["setTimeout"] });
      let attempts = 0;
      const upstream = async () => {
        attempts++;
        if (scenario === "json") return budgetJson();
        if (scenario === "early") return early(denialFrame);
        if (scenario === "delayed") return early(denialFrame, 61_000);
        return attempts === 1 ? Response.json({ error: { type: "RateLimitError" } }, { status: 429, headers: { "retry-after": "0.001" } }) : Response.json({ text: "Success" });
      };
      const original = globalThis.fetch;
      t.after(() => { globalThis.fetch = original; });
      globalThis.fetch = Object.assign(upstream, { preconnect: original.preconnect });
      const v2 = adapter === "V2" ? await installedV2((request) => proxyV2ProviderInference({
        request, session: { baseUrl: "https://den.example.invalid", token: "den-fixture-token", orgId: "org_fixture" },
        expectedKey: "local-fixture-key", current: () => true, active: new Set(),
        fetch: (target) => target.startsWith("https://den.example.invalid/")
          ? Promise.resolve(Response.json({ inferenceProvider: { id, apiKey: "ow_gw_fixture_key", providerConfig: { api: base, npm: "@ai-sdk/openai-compatible" } } }))
          : upstream(),
      })) : null;
      if (v2) t.after(v2.close);
      const fetcher = v2?.fetcher ?? await installedV1();
      const model = new MockLanguageModelV3({ doGenerate: async () => {
        const response = await fetcher(new Request(url, { method: "POST", headers: { authorization: "Bearer local-fixture-key", "content-type": "application/json" }, body: "{}" }));
        const responseBody = await response.text();
        if (!response.ok) throw new APICallError({ message: "Model provider refused the request", url, requestBodyValues: {},
          statusCode: response.status, responseHeaders: Object.fromEntries(response.headers), responseBody,
          ...(response.headers.get("x-should-retry") === "false" ? { isRetryable: false } : {}),
        });
        return { content: [{ type: "text", text: "Success" }], finishReason: { unified: "stop", raw: "stop" },
          usage: { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } }, warnings: [] };
      } });
      const generation = generateText({ model, prompt: "Hello", maxRetries: 2 });
      const verified = scenario === "throughput" ? generation.then((result) => assert.equal(result.text, "Success")) : assert.rejects(generation, (error: unknown) => {
        assert.ok(APICallError.isInstance(error));
        assert.equal(error.statusCode, 429);
        assert.equal(error.isRetryable, false);
        assert.equal(error.responseHeaders?.["x-openwork-error-code"], PROVIDER_BUDGET_ERROR_CODE);
        return true;
      });
      if (scenario === "delayed") {
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.equal(attempts, 1);
        t.mock.timers.tick(60_001);
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.equal(attempts, 1);
        t.mock.timers.tick(999);
      }
      await verified;
      assert.equal(attempts, scenario === "throughput" ? 2 : 1);
    });
  }
}
