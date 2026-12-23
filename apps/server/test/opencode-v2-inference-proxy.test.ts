import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createChatStreamNormalizer } from "../src/chat-stream-content.js";
import { createV2ProviderSessionBridge } from "../src/opencode-v2-provider-session.js";
import { createProviderSecretRedactor, PROVIDER_CONNECT_CACHE_MS, proxyV2ProviderInference } from "../src/opencode-v2-inference-proxy.js";

const den = { baseUrl: "https://den.example.invalid", token: "host-only-den-inference-secret", orgId: "org_inference" };
const gatewayKey = "ow_gw_host_only_reusable_gateway_key";
const providerId = "ipr_fixture";
const gatewayBase = `https://gateway.example.invalid/api/v1/providers/${providerId}`;
const connected = (npm?: string) => Response.json({ inferenceProvider: { id: providerId, apiKey: gatewayKey, providerConfig: { npm, options: { baseURL: gatewayBase } } } });

test("HTTP inference resolves raw Gateway auth server-side, translating native protocol keys and preserving semantic data/quota markers", async () => {
  let connects = 0;
  let inferences = 0;
  const bridge = await createV2ProviderSessionBridge(() => den, { fetch: async (url, init) => {
    const headers = new Headers(init?.headers);
    if (url.startsWith(den.baseUrl)) {
      connects++;
      assert.equal(url, `${den.baseUrl}/v1/inference-providers/${providerId}/connect`);
      assert.equal(headers.get("authorization"), `Bearer ${den.token}`);
      return connected();
    }
    inferences++;
    assert.equal(init?.method, "POST");
    assert.equal(init?.redirect, "error");
    assert.ok(url.startsWith(gatewayBase + "/"));
    assert.ok(!url.includes("key="));
    assert.equal(headers.get("authorization"), `Bearer ${gatewayKey}`);
    for (const name of ["host", "cookie", "x-api-key", "api-key", "x-goog-api-key", "x-openwork-org-id", "x-openwork-legacy-org-id"]) assert.equal(headers.get(name), null, name);
    assert.equal(headers.get("anthropic-version"), "2023-06-01");
    assert.equal(headers.get("x-openwork-gateway-request-model"), "gwm_fixture");
    assert.equal(headers.get("x-opencode-session"), "ses_fixture");
    assert.equal(headers.get("x-opencode-session-id"), "ses_fixture");
    assert.equal(headers.get("x-session-affinity"), null);
    assert.equal(Buffer.from(init?.body instanceof Uint8Array ? init.body : []).toString(), '{"model":"gwm_fixture","stream":true}');
    return new Response(new ReadableStream({ start(output) {
      const text = JSON.stringify({ error: { source: "openwork_gateway", code: "openwork_gateway_usage_limit_exceeded", type: "usage_limit_error", message: "You have reached your AI Gateway usage limit." }, denEcho: den.token, gatewayEcho: gatewayKey });
      for (let i = 0; i < text.length; i += 3) output.enqueue(new TextEncoder().encode(text.slice(i, i + 3)));
      output.close();
    } }), { status: 429, headers: { "content-type": "application/json", "x-openwork-error-code": "openwork_gateway_usage_limit_exceeded", "x-openwork-usage-state": "blocked", "retry-after": "123", "x-should-retry": "false", "set-cookie": "inference_probe=present; HttpOnly; Secure; SameSite=Strict", location: gatewayKey, "x-raw-key": gatewayKey } });
  } });
  try {
    const metadata = await (await fetch(bridge.url, { headers: { authorization: `Bearer ${bridge.token}` } })).json();
    assert.match(metadata.inferenceKey, /^ow_local_[a-f0-9]{64}$/);
    const protocols = [
      ["chat/completions", "authorization"], ["v1/chat/completions", "authorization"], ["responses", "api-key"], ["v1/responses", "authorization"],
      ["messages", "x-api-key"], ["v1/messages", "x-api-key"], ["models/gemini-fixture:generateContent", "x-goog-api-key"],
      ["v1beta/models/gemini-fixture:streamGenerateContent", "query"], ["v1/models/gemini-fixture:generateContent", "query"],
    ];
    for (const [path, auth] of protocols) {
      const headers: Record<string, string> = { "content-type": "application/json", "anthropic-version": "2023-06-01", "x-openwork-gateway-request-model": "gwm_fixture", "x-opencode-session": "ses_fixture", "x-opencode-session-id": "ses_fixture", "x-session-affinity": "ses_fixture", cookie: "untrusted-client-cookie", "x-openwork-org-id": "org_evil" };
      if (auth !== "query") headers[auth] = auth === "authorization" ? `Bearer ${metadata.inferenceKey}` : metadata.inferenceKey;
      const query = auth === "query" ? `?key=${metadata.inferenceKey}&alt=sse` : "";
      const response = await fetch(`${metadata.inferenceOrigin}/api/v1/providers/${providerId}/${path}${query}`, { method: "POST", headers, body: '{"model":"gwm_fixture","stream":true}' });
      assert.equal(response.status, 429, path);
      assert.equal(response.headers.get("x-openwork-error-code"), "openwork_gateway_usage_limit_exceeded");
      assert.equal(response.headers.get("x-openwork-usage-state"), "blocked");
      assert.equal(response.headers.get("retry-after"), "123");
      assert.equal(response.headers.get("x-should-retry"), "false");
      for (const name of ["set-cookie", "location", "x-raw-key"]) assert.equal(response.headers.get(name), null);
      const body = await response.text();
      assert.ok(!body.includes(den.token));
      assert.ok(!body.includes(gatewayKey));
      assert.equal(JSON.parse(body).error.message, "You have reached your AI Gateway usage limit.");
    }
    assert.equal(inferences, protocols.length);
    assert.equal(connects, 1, "one provider lookup serves the requests that follow it within the cache window");
  } finally { await bridge.close(); }
});

test("a provider lookup is reused briefly, and dropped on expiry, an inventory change, a Gateway auth failure or a new identity", async () => {
  let session = den;
  let connects = 0;
  let gatewayStatus = 200;
  let events: ReadableStreamDefaultController<Uint8Array> | undefined;
  const usedKeys: (string | null)[] = [];
  const bridge = await createV2ProviderSessionBridge(() => session, { fetch: async (url, init) => {
    if (url.endsWith("/inventory/events")) return new Response(new ReadableStream<Uint8Array>({ start(output) { events = output; output.enqueue(new TextEncoder().encode(": ready\n\n")); } }), { headers: { "content-type": "text/event-stream" } });
    if (url.startsWith(den.baseUrl)) {
      connects++;
      const rotated = `${gatewayKey}_${connects}`;
      return Response.json({ inferenceProvider: { id: providerId, apiKey: rotated, providerConfig: { options: { baseURL: gatewayBase } } } });
    }
    usedKeys.push(new Headers(init?.headers).get("authorization"));
    return Response.json({ text: "approved" }, { status: gatewayStatus });
  } });
  const read = async () => (await (await fetch(bridge.url, { headers: { authorization: `Bearer ${bridge.token}` } })).json());
  const post = async (metadata: { inferenceOrigin: string; inferenceKey: string }) => {
    const response = await fetch(`${metadata.inferenceOrigin}/api/v1/providers/${providerId}/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${metadata.inferenceKey}` }, body: "{}" });
    await response.text();
    return response.status;
  };
  mock.timers.enable({ apis: ["Date"] });
  try {
    const metadata = await read();
    assert.equal(await post(metadata), 200);
    assert.equal(await post(metadata), 200);
    assert.equal(connects, 1, "the second request reuses the lookup");

    mock.timers.tick(PROVIDER_CONNECT_CACHE_MS - 1);
    assert.equal(await post(metadata), 200);
    assert.equal(connects, 1);
    mock.timers.tick(1);
    assert.equal(await post(metadata), 200);
    assert.equal(connects, 2, "an expired lookup is asked again");
    assert.ok(PROVIDER_CONNECT_CACHE_MS <= 60_000, "a revoked or rotated credential is reused for at most a minute");

    bridge.invalidateInventory();
    assert.equal(await post(metadata), 200);
    assert.equal(connects, 3, "a local inventory refresh drops the lookup");

    const stream = await fetch(new URL(bridge.url).origin + "/v1/inference-providers/inventory/events", { headers: { authorization: `Bearer ${bridge.token}`, "x-openwork-provider-identity": metadata.identity } });
    const reader = stream.body?.getReader();
    assert.match(new TextDecoder().decode((await reader?.read())?.value), /heartbeat/);
    events?.enqueue(new TextEncoder().encode("event: inventory.changed\ndata: {}\n\n"));
    assert.match(new TextDecoder().decode((await reader?.read())?.value), /inventory\.changed/);
    assert.equal(await post(metadata), 200);
    assert.equal(connects, 4, "an inventory change from Den drops the lookup");
    await reader?.cancel();

    gatewayStatus = 401;
    assert.equal(await post(metadata), 401);
    assert.equal(connects, 4);
    gatewayStatus = 200;
    assert.equal(await post(metadata), 200);
    assert.equal(connects, 5, "a Gateway auth failure drops the lookup");
    assert.deepEqual(usedKeys.slice(-2), [`Bearer ${gatewayKey}_4`, `Bearer ${gatewayKey}_5`]);

    session = { ...den, token: "new-account-den-token", orgId: "org_new" };
    assert.equal(await post(metadata), 401, "the previous identity's key no longer works");
    assert.equal(await post(await read()), 200);
    assert.equal(connects, 6, "a new identity never reuses the previous identity's lookup");
  } finally { mock.timers.reset(); await bridge.close(); }
});

test("Anthropic beta messages and Azure deployment Responses forward only their supported shapes", async () => {
  let npm = "@ai-sdk/anthropic";
  const requests: string[] = [];
  const bridge = await createV2ProviderSessionBridge(() => den, { fetch: async (url, init) => {
    if (url.startsWith(den.baseUrl)) return connected(npm);
    requests.push(url);
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("authorization"), `Bearer ${gatewayKey}`);
    assert.equal(headers.get("x-api-key"), null);
    assert.equal(headers.get("api-key"), null);
    return Response.json({ output: "approved" });
  } });
  try {
    const metadata = await (await fetch(bridge.url, { headers: { authorization: `Bearer ${bridge.token}` } })).json();
    const post = (path: string) => fetch(`${metadata.inferenceOrigin}/api/v1/providers/${providerId}/${path}`, {
      method: "POST", headers: { [npm === "@ai-sdk/azure" ? "api-key" : "x-api-key"]: metadata.inferenceKey }, body: "{}",
    });
    const betaPath = "messages?beta=true";
    const azurePath = "deployments/fixture-v2.1_test/responses?api-version=2025-04-01-preview";
    for (const variant of ["@ai-sdk/anthropic", "@ai-sdk/google-vertex/anthropic"]) {
      npm = variant;
      bridge.invalidateInventory();
      const response = await post(betaPath);
      assert.equal(response.status, 200, variant);
      assert.deepEqual(await response.json(), { output: "approved" });
    }
    assert.equal((await post(azurePath)).status, 404);
    npm = "@ai-sdk/azure";
    bridge.invalidateInventory();
    const response = await post(azurePath);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { output: "approved" });
    assert.equal((await post(betaPath)).status, 404);
    for (const path of [
      "deployments/../fixture/responses", "deployments/%252e%252e/responses", "deployments/a%2Fb/responses",
      "deployments/a%5Cb/responses", "deployments/a/b/responses", "deployments//responses", "deployments/fixture/responses/",
      "deployments/fixture/responses?api-version=", "deployments/fixture/responses?api-version=v1&api-version=v1",
      "responses/compact", "deployments/fixture/responses/compact?api-version=v1", "responses?beta=true",
    ]) assert.equal((await post(path)).status, 404, path);
    npm = "@ai-sdk/anthropic";
    for (const path of ["messages?beta=false", "messages?beta=True", "messages?beta=", "messages?beta=true&beta=true"]) {
      assert.equal((await post(path)).status, 404, path);
    }
    assert.deepEqual(requests, [betaPath, betaPath, azurePath].map(path => `${gatewayBase}/${path}`));
  } finally { await bridge.close(); }
});

test("Bedrock native model operations preserve the request path, gateway auth, and binary event stream", async () => {
  const requestBody = '{"messages":[{"role":"user","content":[{"text":"hello"}]}]}';
  const eventStream = "application/vnd.amazon.eventstream";
  const bytes = Uint8Array.of(0x00, 0x80, 0xff, 0x7b, 0x7d);
  const model = "us.anthropic.claude-fixture-v1:0";
  const requests: string[] = [];
  const bridge = await createV2ProviderSessionBridge(() => den, { fetch: async (url, init) => {
    const headers = new Headers(init?.headers);
    if (url.startsWith(den.baseUrl)) {
      assert.equal(headers.get("authorization"), `Bearer ${den.token}`);
      return connected();
    }
    requests.push(url);
    assert.equal(headers.get("authorization"), `Bearer ${gatewayKey}`);
    assert.equal(headers.get("content-type"), "application/json");
    assert.equal(Buffer.from(init?.body instanceof Uint8Array ? init.body : []).toString(), requestBody);
    if (url.endsWith("stream")) return new Response(new ReadableStream({ start(output) {
      output.enqueue(bytes.subarray(0, 2));
      output.enqueue(bytes.subarray(2));
      output.close();
    } }), { headers: { "content-type": eventStream } });
    return Response.json({ output: "approved" });
  } });
  try {
    const metadata = await (await fetch(bridge.url, { headers: { authorization: `Bearer ${bridge.token}` } })).json();
    const post = (path: string, key = metadata.inferenceKey) => fetch(`${metadata.inferenceOrigin}/api/v1/providers/${providerId}/${path}`, {
      method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: requestBody,
    });
    const paths = [
      `model/${model}/converse`, `model/${encodeURIComponent(model)}/converse-stream`,
      `model/${model}/invoke`, `model/${encodeURIComponent(model)}/invoke-with-response-stream`,
    ];
    for (const path of paths) {
      const response = await post(path);
      assert.equal(response.status, 200, path);
      if (path.endsWith("stream")) {
        assert.equal(response.headers.get("content-type"), eventStream);
        assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
      } else assert.deepEqual(await response.json(), { output: "approved" });
    }
    for (const path of [
      "model/../converse", "model/%2e%2e/converse", "model/%252e%252e/converse", "model/a/b/converse",
      "model/a%2fb/converse", "model/a%5Cb/converse", "model/a%0A/converse", "model/%ZZ/converse", "model//converse",
      `model/${model}/converse/extra`, `model/${model}/converse/`, `model/${model}/delete`, `model/${model}/converse?unexpected=value`,
    ]) {
      const response = await post(path);
      assert.equal(response.status, 404, path);
      assert.deepEqual(await response.json(), { error: "not_found" });
    }
    const unauthorized = await post(paths[1], "wrong-key");
    assert.equal(unauthorized.status, 401);
    assert.deepEqual(await unauthorized.json(), { error: "provider_inference_unauthorized" });
    assert.deepEqual(requests, paths.map(path => `${gatewayBase}/${path}`));
  } finally { await bridge.close(); }
});

test("Bedrock binary streams fail closed if a gateway credential spans chunks", async () => {
  const localKey = "ow_local_fixture";
  const active = new Set<AbortController>();
  const response = await proxyV2ProviderInference({
    request: new Request(`http://127.0.0.1/api/v1/providers/${providerId}/model/fixture/converse-stream`, {
      method: "POST", headers: { authorization: `Bearer ${localKey}` }, body: "{}",
    }),
    session: den, expectedKey: localKey, current: () => true, active,
    fetch: async url => url.startsWith(den.baseUrl) ? connected() : new Response(new ReadableStream({ start(output) {
      output.enqueue(Buffer.from(gatewayKey.slice(0, 8)));
      output.enqueue(Buffer.from(gatewayKey.slice(8)));
      output.close();
    } }), { headers: { "content-type": "application/vnd.amazon.eventstream" } }),
  });
  await assert.rejects(response.arrayBuffer(), /Inference stream ended/);
  assert.equal(active.size, 0);
});

test("identity-bound ephemeral keys expire on account replacement/bridge close; a new bridge key can infer without a catalog refresh", async () => {
  let session = den;
  let inference = 0;
  const fetcher = async (url: string) => url.startsWith(den.baseUrl) ? connected() : (inference++, Response.json({ text: "approved" }));
  const one = await createV2ProviderSessionBridge(() => session, { fetch: fetcher });
  const two = await createV2ProviderSessionBridge(() => session, { fetch: fetcher });
  const read = async (bridge: typeof one) => (await (await fetch(bridge.url, { headers: { authorization: `Bearer ${bridge.token}` } })).json());
  const post = (metadata: { inferenceOrigin: string; inferenceKey: string }, path = "chat/completions") => fetch(`${metadata.inferenceOrigin}/api/v1/providers/${providerId}/${path}`, { method: "POST", headers: { authorization: `Bearer ${metadata.inferenceKey}` }, body: "{}" });
  try {
    const before = await read(one);
    const warm = await read(two);
    assert.equal(before.identity, warm.identity);
    assert.notEqual(before.inferenceKey, warm.inferenceKey);
    assert.notEqual(before.inferenceOrigin, warm.inferenceOrigin);
    assert.equal((await post(warm)).status, 200, "portable catalog needs only newly rebound proxy auth");
    assert.equal((await post({ ...warm, inferenceKey: before.inferenceKey })).status, 401);
    for (const path of ["admin", "models", "models/gemini/delete", "files", "v1/mcp/token", "messages/batches", "responses/some-id/cancel"]) assert.equal((await post(warm, path)).status, 404, path);
    session = { ...den, token: "new-account-den-token", orgId: "org_new" };
    assert.equal((await post(before)).status, 401, "old key cannot acquire the new identity's Gateway credential");
    assert.equal((await post(warm)).status, 401);
    assert.equal(inference, 1);
    const after = await read(one);
    assert.notEqual(after.inferenceKey, before.inferenceKey);
    assert.equal((await post(after)).status, 200);
    await one.close();
    await assert.rejects(() => post(after));
  } finally { await one.close(); await two.close(); }
});

test("inference identity is fenced after the awaited per-request connect", async () => {
  let session = den;
  let release: (() => void) | undefined;
  let entered: (() => void) | undefined;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let inference = 0;
  const bridge = await createV2ProviderSessionBridge(() => session, { fetch: async (url) => {
    if (url.startsWith(den.baseUrl)) { entered?.(); await blocked; return connected(); }
    inference++; return Response.json({ text: "must not run" });
  } });
  try {
    const metadata = await (await fetch(bridge.url, { headers: { authorization: `Bearer ${bridge.token}` } })).json();
    const pending = fetch(`${metadata.inferenceOrigin}/api/v1/providers/${providerId}/responses`, { method: "POST", headers: { authorization: `Bearer ${metadata.inferenceKey}` }, body: "{}" });
    await ready;
    session = { ...den, token: "new-account-den-token", orgId: "org_new" };
    release?.();
    assert.equal((await pending).status, 409);
    assert.equal(inference, 0);
  } finally { await bridge.close(); }
});

test("stream redaction spans arbitrary chunk boundaries without holding ordinary SSE heartbeats", () => {
  const redact = createProviderSecretRedactor([gatewayKey, den.token]);
  assert.equal(redact(": heartbeat\n\n"), ": heartbeat\n\n");
  assert.equal(redact("data: hello\n\n"), "data: hello\n\n");
  assert.equal(redact("before " + gatewayKey.slice(0, 7)), "before ");
  assert.equal(redact(gatewayKey.slice(7) + " after\n\n"), "[redacted] after\n\n");
  let result = "";
  for (const character of den.token) result += redact(character);
  result += redact("", true);
  assert.equal(result, "[redacted]");
});

test("compatible chat streams deliver reasoning, tool calls and answer text to the desktop engine", async () => {
  const localKey = "ow_local_fixture";
  const chunk = (delta: unknown, finish_reason: string | null = null) =>
    JSON.stringify({ choices: [{ index: 0, delta, finish_reason }], usage: {} });
  const reasoning = { type: "reasoning", summary: [{ type: "summary_text", text: "Checking " }, { type: "summary_text", text: "SQL." }] };
  const tool = { index: 0, id: "call_1", type: "function", function: { name: "execute_sql", arguments: '{"query":"SELECT 1"}' } };
  const frames = [
    ": keepalive",
    "id: 1\r\ndata: " + chunk({ content: [reasoning] }).replace('"usage":', '\r\ndata: "usage":'),
    "data: " + chunk({ content: [{ type: "text", text: "Vérifying" }, { type: "text", text: " SQL" }] }),
    "data: " + chunk({ tool_calls: [tool] }, "tool_calls"),
    "data: [DONE]",
  ];
  const bytes = new TextEncoder().encode(frames.join("\r\n\r\n") + "\r\n\r\n");
  const response = await proxyV2ProviderInference({
    request: new Request(`http://localhost/api/v1/providers/${providerId}/chat/completions`, {
      method: "POST", headers: { authorization: `Bearer ${localKey}` }, body: '{"stream":true}',
    }),
    session: den, expectedKey: localKey, current: () => true, active: new Set(),
    fetch: async url => url.startsWith(den.baseUrl) ? connected("@ai-sdk/openai-compatible") : new Response(
      new ReadableStream({ start(controller) {
        for (let i = 0; i < bytes.length; i += 3) controller.enqueue(bytes.subarray(i, i + 3));
        controller.close();
      } }), { headers: { "content-type": "text/event-stream; charset=utf-8" } },
    ),
  });
  const events = (await response.text()).trimEnd().split(/\r?\n\r?\n/);
  assert.equal(events[0], ": keepalive");
  assert.match(events[1], /^id: 1\r?\n/);
  const json = (frame: string) => JSON.parse(frame.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5)).join("\n"));
  assert.deepEqual(json(events[1]), JSON.parse(chunk({ reasoning_content: "Checking SQL." })));
  assert.deepEqual(json(events[2]), JSON.parse(chunk({ content: "Vérifying SQL" })));
  assert.equal(events[3], frames[3]);
  assert.equal(events[4], "data: [DONE]");
});

test("ordinary, unfamiliar and oversized events pass through, then normalization resumes", () => {
  const normalize = createChatStreamNormalizer();
  const frame = (content: unknown) => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n';
  for (const input of [frame("plain"), frame([{ type: "audio", data: "opaque" }]), "data: [DONE]\n\n"]) {
    assert.equal(normalize(input, false), input);
  }
  const large = frame("a".repeat(2 * 1024 * 1024 + 1));
  const split = large.length - 8;
  assert.equal(normalize(large.slice(0, split), false) + normalize(large.slice(split), false), large);
  assert.equal(normalize(frame([{ type: "text", text: "answer" }]), false), frame("answer"));
});
