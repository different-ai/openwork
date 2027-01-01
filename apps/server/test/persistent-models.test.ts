import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sha256 } from "@openwork/types/extensions";
import { desktopRoutes } from "../src/persistent-models.js";
import type { OpencodeV2ProviderSpec } from "../src/managed-opencode-v2.js";
import { createV2ProviderSessionBridge } from "../src/opencode-v2-provider-session.js";

const session = { orgId: "org_demo", token: "server-only-test-token", baseUrl: "https://example.invalid/api/den" };
const actor = { organizationId: session.orgId, memberId: "member", userId: "user" };
const origin = "http://127.0.0.1:9910";
const modelID = "gpt-6.3-astra";
const providerID = "local-openai";
const model = { id: modelID, name: "Astra" };
const provider: OpencodeV2ProviderSpec = {
  id: providerID, name: "Local", settings: { transport: "http" }, apiKey: "dummy-for-contract-tests",
  package: "@opencode/ai/providers/openai", models: [model],
};
const pin = "example:1:" + "3".repeat(64);
const variant = "ow_persist_" + (await sha256([session.orgId, actor.memberId, pin].join(":"))).slice(0, 24);
const gateway = { providerID: "ipr_" + "7".repeat(26), modelID: "gwm_astra_alias" };
const persistent = { pin, variant, gateways: [gateway] };
const policy = {
  den: session.baseUrl, organizationId: session.orgId, memberId: actor.memberId, providerID, modelID,
  endpoint: "https://api.openai.com/v1/responses", keySha256: await sha256(provider.apiKey),
};

test("only a reviewed Responses endpoint, exact member, credential, model and engine can enable direct reasoning", async t => {
  const root = await mkdtemp(join(tmpdir(), "desktop-routes-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "policy.json");
  const configure = (rows: unknown[]) => writeFile(file, JSON.stringify(rows));
  const signal = new AbortController().signal;
  let version = "2.7.0";
  let selected: OpencodeV2ProviderSpec[] = [provider];
  const host = { version: () => version, providers: () => selected, directFile: file };
  const approve = async () => Response.json({ ...actor, persistent: { ...persistent, gateways: [] } });
  const list = () => desktopRoutes(host, session, origin, approve, signal);
  assert.deepEqual(await list(), []);
  await configure([policy]);
  assert.deepEqual(await list(), [{ providerID, modelID, endpoint: policy.endpoint, pin, variant, keySha256: policy.keySha256, gateway: false }]);
  for (const override of [
    { package: "@opencode/ai/providers/openai-compatible" }, { native: true }, { settings: { transport: "websocket" } },
    { apiKey: "different" }, { baseUrl: "https://api.openai.com/v2" }, { blacklist: [modelID] }, { whitelist: ["different"] },
    { models: [model, model] }, { models: [] }, { headers: { "OPENAI-PROJECT": "other" } },
    { settings: { transport: "http", organization: "foreign" } },
    ...[{ status: "deprecated" }, { id: "untrusted-alias" }, { reasoning: false }, { tool_call: false },
      { headers: { Authorization: "different" } }, { options: { transport: "sse" } }].map(config => ({ models: [{ ...model, config }] })),
  ]) {
    selected = [{ ...provider, ...override }];
    assert.deepEqual(await list(), []);
  }
  selected = [provider, provider];
  assert.deepEqual(await list(), []);
  selected = [provider];
  for (const override of [
    { memberId: "different" }, { organizationId: "other" }, { modelID: "unsupported" }, { providerID: "other" },
    { den: "https://other.invalid" }, { endpoint: "https://other.invalid/v1/responses" }, { keySha256: "4".repeat(64) },
  ]) {
    await configure([{ ...policy, ...override }]);
    assert.deepEqual(await list(), []);
  }
  await configure([policy, policy]);
  assert.deepEqual(await list(), []);
  await configure([{ ...policy, endpoint: "https://operator.invalid/api/v1/responses" }]);
  selected = [{ ...provider, baseUrl: "https://operator.invalid/api/v1" }];
  assert.equal((await list()).length, 1);
  version = "2.4.5";
  assert.deepEqual(await list(), []);
});

test("the broker rechecks current Den grants, rejects redirects and clears stale pins on failure and account changes", async t => {
  let actorSession: typeof session | null = session;
  let reply = () => Response.json({ ...actor, persistent });
  let calls = 0;
  const bridge = await createV2ProviderSessionBridge(() => actorSession, {
    behaviors: { version: () => "2.7.0", providers: () => [] },
    fetch: async (url, init) => {
      calls++;
      assert.equal(url, session.baseUrl + "/v1/org/extensions/behaviors");
      assert.equal(init?.redirect, "error");
      assert.equal(init?.cache, "no-store");
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer " + session.token);
      assert.equal(new Headers(init?.headers).get("x-openwork-org-id"), session.orgId);
      return reply();
    },
  });
  t.after(() => bridge.close());
  const url = new URL("/model-behaviors", bridge.url);
  const request = () => fetch(url, { headers: { authorization: "Bearer " + bridge.token } });
  const active = () => bridge.persistentPin(gateway.providerID, gateway.modelID, variant);
  assert.equal((await fetch(url)).ok, false);
  assert.equal(calls, 0);
  for (const invalid of [
    () => Response.json(actor), () => Response.json({ ...actor, organizationId: "other", persistent }),
    () => Response.json({ ...actor, memberId: "other", persistent }), () => Response.redirect("https://other.invalid"),
    () => new Response(null, { status: 403 }), () => new Response(null, { status: 503 }),
    () => { throw new Error("offline"); },
  ]) {
    reply = () => Response.json({ ...actor, persistent });
    const response = await request();
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.text();
    assert.ok(!body.includes(session.token));
    assert.equal(JSON.parse(body).routes.length, 1);
    assert.equal(active(), pin);
    assert.equal(bridge.persistentPin("other", gateway.modelID, variant), undefined);
    assert.equal(bridge.persistentPin(gateway.providerID, "other", variant), undefined);
    reply = invalid;
    assert.deepEqual((await (await request()).json()).routes, []);
    assert.equal(active(), undefined);
  }
  reply = () => Response.json({ ...actor, persistent });
  await request();
  actorSession = { ...session, token: "switched-account" };
  assert.equal(active(), undefined);
  actorSession = null;
  assert.equal(await (await request()).json(), null);
  assert.equal(active(), undefined);
});

test("a native Gateway route works without an extension and never grants a direct connection", async () => {
  const host = { version: () => "2.7.0", providers: () => [provider] };
  const list = (memberId: string) => desktopRoutes(host, session, origin, async () =>
    Response.json({ ...actor, memberId, nativeGateways: [gateway] }), new AbortController().signal);
  const [route] = await list(actor.memberId);
  assert.equal(route?.gateway, true);
  assert.equal(route.modelID, gateway.modelID);
  assert.match(route.pin, /^gateway-native:1:[a-f0-9]{64}$/);
  assert.equal(route.variant, "ow_persist_" + (await sha256([actor.organizationId, actor.memberId, route.pin].join(":"))).slice(0, 24));
  assert.notEqual((await list("another-member"))[0].pin, route.pin);
});
