import assert from "node:assert/strict";
import { test } from "node:test";
import { testPersonalProvider } from "../src/personal-provider-test.js";

const fixture = { provider: "openai", model: "fixture", key: "synthetic-key" };
const reply = { choices: [{ message: { content: "OK" } }] };
const controller = new AbortController();

for (const [provider, path, body] of [
  ["openai", "/v1/chat/completions", reply],
  ["anthropic", "/v1/messages", { content: [{ type: "text", text: "Hi" }] }],
  ["google", "/v1beta/models/fixture:generateContent", { candidates: [{ content: { parts: [{ text: "OK" }] } }] }],
  ["ollama", "/v1/chat/completions", reply],
] as const) test(`${provider} sends only one short prompt and requires text in the response`, async () => {
  const sent: string[] = [];
  const result = await testPersonalProvider({ ...fixture, provider, key: provider === "ollama" ? undefined : fixture.key }, controller.signal, {
    fetch: async (url, init) => {
      assert.equal(init.redirect, "error");
      assert.ok(!url.includes(fixture.key));
      if (init.method === "GET") return Response.json({ data: [{ id: "another" }] });
      sent.push(new URL(url).pathname);
      assert.ok(!String(init.body).includes(fixture.key));
      assert.ok(String(init.body).includes("OK"));
      return Response.json(body);
    },
  });
  assert.deepEqual(sent, [path]);
  assert.equal(result.outcome, "working");
  if (provider === "openai") assert.equal(result.unlisted, true);
});

for (const [status, body, outcome] of [
  [401, "invalid_api_key", "key"], [402, "billing_error", "credit"], [403, "denied", "access"],
  [429, "insufficient_quota", "credit"], [429, "slow_down", "rate_limit"],
  [400, "model_not_found", "access"], [400, "bad_request", "rejected"], [503, "overloaded", "unreachable"],
  [200, "empty", "no_reply"],
] as const) test(`a ${status} ${body} response returns only a safe category`, async () => {
  const result = await testPersonalProvider({ ...fixture, provider: "custom", baseUrl: "https://custom.example.test/v1" }, controller.signal, {
    fetch: async (url, init) => {
      assert.equal(url, "https://custom.example.test/v1/chat/completions");
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer synthetic-key");
      return Response.json({ error: { code: body, message: "private provider text" } }, { status });
    },
  });
  assert.deepEqual(result, { outcome });
});

test("a saved personal key never follows a changed destination or a redirect", async () => {
  let reads = 0;
  const options = {
    readKey: async () => { reads++; return fixture.key; },
    fetch: async (url: string, init: RequestInit) => {
      assert.equal(new URL(url).origin, "https://api.openai.com");
      assert.equal(init.redirect, "error");
      return Response.json(reply);
    },
  };
  for (const baseUrl of ["https://third-party.example.test", "http://other.test", "https://user:pass@other.test"]) {
    const result = await testPersonalProvider({ provider: "openai", model: "fixture", baseUrl }, controller.signal, options);
    assert.notEqual(result.outcome, "working");
  }
  assert.equal(reads, 0);
  assert.equal((await testPersonalProvider({ provider: "openai", model: "fixture" }, controller.signal, options)).outcome, "working");
  assert.equal(reads, 1);
});

test("cancelling while local inference is in progress aborts the only call", async () => {
  const cancel = new AbortController();
  let calls = 0;
  const result = await testPersonalProvider({ provider: "ollama", model: "fixture" }, cancel.signal, {
    fetch: async (_, init) => {
      calls++;
      cancel.abort();
      assert.equal(init.signal?.aborted, true);
      throw new Error("aborted");
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.outcome, "cancelled");
});

test("an explicit local Ollama address never falls back to a saved key or a different endpoint", async () => {
  const result = await testPersonalProvider({ provider: "ollama", model: "local", baseUrl: "http://127.0.0.1:11435/v1" }, controller.signal, {
    readKey: async () => { throw new Error("unexpected key read"); },
    fetch: async (url, init) => {
      assert.equal(url, "http://127.0.0.1:11435/v1/chat/completions");
      assert.equal(new Headers(init.headers).has("authorization"), false);
      return Response.json(reply);
    },
  });
  assert.deepEqual(result, { outcome: "working" });
});
