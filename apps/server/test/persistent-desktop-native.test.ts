import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import constants from "../../../constants.json" with { type: "json" };
import { createManagedOpencodeV2Server, type ManagedOpencodeV2Server } from "../src/managed-opencode-v2.js";
import { createV2ProviderSessionBridge } from "../src/opencode-v2-provider-session.js";
import { events } from "./fixtures/persistent-responses.js";

const binary = process.env.OPENWORK_TEST_OPENCODE2;
const astra = "gpt-6.3-astra";
const organizationId = "org_private";
const memberId = "member_fixture";
const actor = { organizationId, memberId, userId: "usr_fixture" };
const providerID = "ipr_" + "1".repeat(26);
const modelID = "gwm_" + ["1", "2", "3"].map(n => n.repeat(26)).join("_");
const pin = "fixture:1:" + "b".repeat(64);
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const variant = "ow_persist_" + digest([organizationId, memberId, pin].join(":")).slice(0, 24);
const scheduled = { id: "longWork", label: "Persistent", protocol: "openai.responses",
  capability: "persistent-reasoning", persistent: { deadline: "24h", clock: true, sleepUntilWake: true },
  appendInstructions: "Keep a log of sources.", maxOutputTokens: 512 };
const persistent = { variant, pin, scheduled, gateways: [{ providerID, modelID }] };
const plan = { id: "economical", label: "Economical", protocol: "openai.responses", effort: "low", maxOutputTokens: 256 };
const behaviors = [plan, { ...plan, id: "unsupported", label: "Unsupported", effort: "medium" },
  { ...plan, id: "capped", label: "Capped", effort: undefined }].map(plan => ({
    pin, variant: "ow_behavior_" + digest([organizationId, memberId, pin, plan.id].join(":")).slice(0, 24),
    plan, gateways: persistent.gateways,
  }));
const [{ variant: choice }, { variant: unsupported }, { variant: capped }] = behaviors;
function metadata(provider: string, model: string) {
  return { openwork: { persistentVariant: variant, persistentProviderID: provider, persistentModelID: model } };
}
type Item = Record<string, unknown>;

test("managed Desktop picks up signed-in Persistent routes through fd 3 and checks each native dispatch", {
  skip: binary ? false : "Set OPENWORK_TEST_OPENCODE2 to the pinned CLI", timeout: 60_000,
}, async t => {
  assert.ok(binary);
  const root = await realpath(await mkdtemp(join(tmpdir(), "ow-desktop-persistent-")));
  const home = join(root, "home");
  const directory = join(root, "workspace");
  const directFile = join(root, "direct.json");
  for (const path of [home, directory]) await mkdir(path);
  const brief = join(directory, "brief.txt");
  await writeFile(brief, "Fixture observation");
  const directKey = randomUUID();
  const denToken = randomUUID();
  const gatewayKey = "ow_gw_" + randomUUID();
  const calls: { url?: string; headers: IncomingHttpHeaders; body: Item & { input: Item[]; tools: Item[] } }[] = [];
  let origin = "";
  let signedIn = false;
  let enabled = true;
  let checks = 0;
  let failure: unknown;
  let action = "";
  let disconnects = 0;
  const source = createServer(async (request, response) => {
    try {
      const url = request.url;
      const json = (data: unknown) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(data));
      if (request.method === "POST") {
        assert.ok(url === "/v1/responses" || url === "/api/v1/providers/" + providerID + "/responses");
        let text = "";
        for await (const chunk of request) text += chunk;
        calls.push({ url, headers: request.headers, body: JSON.parse(text) });
        response.writeHead(200, { "content-type": "text/event-stream" });
        const next = action;
        action = "";
        if (next === "hold") {
          response.once("close", () => { disconnects++ });
          return response.write(": waiting\n\n");
        }
        if (next === "rest") return response.end(events(calls.length, [
          { type: "reasoning_deadline", id: "rd_rest", reason: "activated", deadline: new Date(Date.now() + 86_400_000).toISOString() },
          { type: "function_call", id: "fc_rest", call_id: "call_rest", name: "openwork_rest",
            arguments: JSON.stringify({ seconds: 30 }), status: "completed" },
        ]));
        return response.end(events(calls.length, next === "read" ? [
          { type: "reasoning_deadline", id: "rd_1", reason: "activated", deadline: new Date(Date.now() + 86_400_000).toISOString() },
          { type: "function_call", id: "fc_1", call_id: "call_read", name: "read", arguments: JSON.stringify({ path: brief }), status: "completed" },
        ] : [{
          type: "message", id: "msg_result_" + calls.length, role: "assistant", status: "completed", phase: "final_answer",
          content: [{ type: "output_text", text: "All done.", annotations: [] }],
        }]));
      }
      if (url?.startsWith("/models")) return json({});
      assert.equal(request.headers.authorization, "Bearer " + denToken);
      if (url === "/v1/org/extensions/behaviors") {
        checks++;
        assert.equal(request.headers["x-openwork-org-id"], organizationId);
        return json(enabled ? { ...actor, persistent, behaviors } : actor);
      }
      if (url?.endsWith("/inventory/events")) {
        response.writeHead(200, { "content-type": "text/event-stream" });
        return response.write(": connected\n\n");
      }
      const provider = {
        id: providerID, providerId: "openai", name: "Fixture Gateway", credentialStatus: "ready",
        providerConfig: { npm: "@ai-sdk/openai", options: { baseURL: origin + "/api/v1/providers/" + providerID } },
        models: [{ id: modelID, name: "Fixture Gateway", upstreamModelId: astra, config: {
          id: modelID, reasoning: true, tool_call: true, options: { reasoningEffort: "high" },
          reasoning_options: [{ type: "effort", values: ["medium", "high"] }],
          variants: { medium: { disabled: true }, quick: { reasoningEffort: "low" } },
        } }],
      };
      return url?.endsWith("/connect")
        ? json({ inferenceProvider: { ...provider, apiKey: gatewayKey } })
        : json({ inferenceProviders: [provider] });
    } catch (error) {
      failure ??= error;
      response.writeHead(500).end();
    }
  });
  source.listen(0, "127.0.0.1");
  await once(source, "listening");
  const address = source.address();
  assert.ok(address && typeof address !== "string");
  origin = "http://127.0.0.1:" + address.port;
  const direct = {
    id: "fixture-direct", name: "Fixture Direct", baseUrl: origin + "/v1", settings: { transport: "http" },
    package: "@opencode/ai/providers/openai", apiKey: directKey,
    models: [{ id: astra, name: "Fixture Direct", config: { reasoning: true, tool_call: true, variants: { high: { reasoningEffort: "high" } } } }],
  };
  const stale = { ...direct, id: "fixture-key-rotated", name: "Rotated" };
  const providers = [direct, stale];
  await writeFile(directFile, JSON.stringify(providers.map(provider => ({
    den: origin, organizationId, memberId, providerID: provider.id, modelID: astra,
    endpoint: origin + "/v1/responses", keySha256: digest(directKey),
  }))));
  const bridge = await createV2ProviderSessionBridge(
    () => signedIn ? { baseUrl: origin, token: denToken, orgId: organizationId } : null,
    { behaviors: { version: () => constants.opencodeV2Version, directFile, providers: () => providers } },
  );
  let engine: ManagedOpencodeV2Server | undefined;
  t.after(async () => {
    await engine?.close();
    source.closeAllConnections();
    await bridge.close();
    await new Promise(resolve => source.close(resolve));
    await rm(root, { recursive: true, force: true });
    if (failure) throw failure;
  });
  const client = engine = await createManagedOpencodeV2Server({
    bin: binary, rootDir: join(root, "engine"), historyDatabase: join(root, "fixture.db"), providerSession: bridge,
    initialProviders: { specs: [direct, { ...stale, apiKey: randomUUID() }], disabled: [], filters: {} },
    env: {
      HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"),
      XDG_CACHE_HOME: join(home, "cache"), XDG_STATE_HOME: join(home, "state"),
      OPENCODE_MODELS_URL: origin + "/models", OPENCODE_DISABLE_MODELS_FETCH: "true",
      HTTP_PROXY: "http://127.0.0.1:1", HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1,localhost",
    },
    isolateProjectConfig: async () => true,
  });
  assert.equal((await client.health()).version, constants.opencodeV2Version);
  async function waitFor<T>(read: () => T | Promise<T>, label: string) {
    for (let n = 0; n < 160; n++) {
      if (failure) throw failure;
      const value = await read();
      if (value) return value;
      await delay(60);
    }
    throw new Error(label + " failed. Behavior checks " + checks + ", inference requests " + calls.length);
  }
  const catalog = async () => {
    const { json } = await client.fetchJson("/api/model", { directory });
    const { data } = json as { data: Array<{ providerID: string; id: string; variants?: { id: string }[] }> };
    return data.filter(item => item.providerID === direct.id || item.providerID === providerID || item.providerID === stale.id);
  };
  const listed = async () => (await catalog()).filter(model => model.variants?.some(item => item.id === variant));
  const api = async (path: string, body?: Item) => {
    const { json, status } = await client.fetchJson("/api/session" + path, body ? { method: "POST", body } : {});
    assert.ok(status === 200 || status === 204, path + " " + status);
    return (json as { data?: Item }).data;
  };
  const create = async (provider: string) => {
    const session = await api("", {
      title: "Fixture", location: { directory }, model: { providerID: provider, id: provider === providerID ? modelID : astra, variant },
    });
    assert.equal(typeof session?.id, "string");
    return "/" + session?.id;
  };
  async function send(session: string, provider = direct.id) {
    return api(session + "/prompt", { text: "Read the fixture.", delivery: "queue",
      metadata: metadata(provider, provider === providerID ? modelID : astra) });
  }
  async function complete(session: string, expected = "succeeded") {
    await waitFor(async () => {
      const response = await api(session + "/message");
      return Array.isArray(response) && response.some(item => item.type === "idle" && item.outcome === expected);
    }, "native " + expected);
  }
  await waitFor(async () => (await catalog()).some(entry => entry.id === astra), "direct provider");
  assert.equal((await listed()).length, 0);
  assert.equal(checks, 0);
  signedIn = true;
  await waitFor(async () => (await listed()).length === 3, "dynamic direct and Gateway approvals");
  for (const entry of await listed()) assert.equal(bridge.persistentPin(entry.providerID, entry.id, variant), pin);
  const count = checks;
  const session = await create(direct.id);
  action = "read";
  await send(session);
  await complete(session);
  assert.equal(calls.length, 2);
  assert.ok(checks >= count + 2);
  assert.equal(calls[0].headers.authorization, "Bearer " + directKey);
  assert.equal(calls[0].headers["x-openwork-persistent"], undefined);
  assert.match(JSON.stringify(calls[1].body.input), /Fixture observation/);
  const gateway = await create(providerID);
  await send(gateway, providerID);
  await complete(gateway);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].headers.authorization, "Bearer " + gatewayKey);
  assert.equal(calls[2].headers["x-openwork-persistent"], pin);
  for (const { body } of calls) {
    assert.equal(body.max_output_tokens, 512);
    assert.match(String(body.instructions), /Keep a log of sources\.$/);
    assert.deepEqual(body.reasoning, { experimental: { persistent: { deadline: "24h" } } });
    assert.deepEqual(body.tools.filter(tool => tool.type === "clock"), [{ type: "clock" }]);
    assert.ok(body.tools.some(tool => tool.name === "openwork_rest"));
  }
  const rejected = await create(stale.id);
  await send(rejected, stale.id);
  await complete(rejected, "failed");
  assert.equal(calls.length, 3, "the engine's rotated credential differs from the approved key");
  for (const [selected, supplied] of [
    [direct.id, undefined],
    [direct.id, { openwork: { persistentVariant: variant } }],
    [direct.id, { openwork: { ...metadata(direct.id, astra).openwork, persistentVariant: variant + "a" } }],
    [direct.id, metadata(providerID, modelID)],
    [providerID, metadata(direct.id, astra)],
    [direct.id, metadata(stale.id, astra)],
    [providerID, metadata(providerID, "gwm_other")],
  ] as const) {
    const target = await create(selected);
    const result = await client.fetchJson("/api/session" + target + "/prompt", {
      method: "POST", body: { text: "No matching one-turn route", metadata: supplied },
    });
    if (result.status === 200) await complete(target, "failed");
    else assert.ok(result.status >= 400);
    assert.equal(calls.length, 3);
  }
  const ordinary = await create(direct.id);
  await api(ordinary + "/model", { model: { providerID: direct.id, id: astra, variant: "high" } });
  await api(ordinary + "/prompt", { text: "Ordinary." });
  await complete(ordinary);
  assert.equal(calls.length, 4);
  assert.equal(calls[3].body.tools.some(tool => tool.name === "openwork_rest" || tool.type === "clock"), false);
  assert.equal(calls[3].headers["x-openwork-persistent"], undefined);
  assert.doesNotMatch(JSON.stringify(calls[3].body.reasoning ?? {}), /persistent/);
  assert.equal((calls[3].body.reasoning as Item)?.effort, "high");
  action = "hold";
  await send(session);
  await waitFor(() => calls.length === 5, "held direct request");
  enabled = false;
  await waitFor(() => disconnects === 1, "revocation");
  await waitFor(async () => (await listed()).length === 0, "removed variants");
  signedIn = false;
  await delay(2400);
  enabled = true;
  signedIn = true;
  await waitFor(async () => (await listed()).length === 3, "new session");
  action = "hold";
  await send(await create(direct.id));
  await waitFor(() => calls.length === 6, "signed-in direct request");
  signedIn = false;
  await waitFor(() => disconnects === 2, "signed out while streaming");
  await waitFor(async () => (await listed()).length === 0, "sign-out withdrawal");
  const before = checks;
  const plain = await api("", { title: "Ordinary", location: { directory }, model: { providerID: direct.id, id: astra } });
  const path = "/" + plain?.id;
  await api(path + "/prompt", { text: "Ordinary." });
  await complete(path);
  assert.equal(calls.length, 7);
  assert.equal(calls[6].body.tools.some(tool => tool.name === "openwork_rest" || tool.type === "clock"), false);
  assert.equal(calls[6].headers["x-openwork-persistent"], undefined);
  assert.equal(checks, before);
  signedIn = true;
  await waitFor(async () => (await listed()).length === 3, "wake session");
  const variants = (await catalog()).find(model => model.providerID === providerID)?.variants?.map(item => item.id);
  assert.ok(variants?.includes(choice) && variants.includes(capped));
  assert.ok(!variants.includes(unsupported));
  const economical = await api("", {
    title: "Economical", location: { directory }, model: { providerID, id: modelID, variant: choice },
  });
  assert.equal(bridge.behaviorChoice(providerID, modelID, choice)?.label, "Economical");
  await api("/" + economical?.id + "/prompt", {
    text: "A brief reply.",
    metadata: { openwork: { ...metadata(providerID, modelID).openwork, persistentVariant: choice } },
  });
  await complete("/" + economical?.id);
  assert.equal(calls.length, 8);
  assert.equal(calls[7].headers["x-openwork-persistent"], undefined);
  assert.equal(calls[7].body.max_output_tokens, 256);
  assert.equal((calls[7].body.reasoning as Item)?.effort, "low");
  assert.ok(!calls[7].body.tools.some(tool => tool.name === "openwork_rest" || tool.type === "clock"));
  const limited = await api("", {
    title: "Capped", location: { directory }, model: { providerID, id: modelID, variant: capped },
  });
  await api("/" + limited?.id + "/prompt", {
    text: "Use the provider default.",
    metadata: { openwork: { ...metadata(providerID, modelID).openwork, persistentVariant: capped } },
  });
  await complete("/" + limited?.id);
  assert.equal(calls[8].body.max_output_tokens, 256);
  assert.equal((calls[8].body.reasoning as Item)?.effort, "high");
  const wake = (input: Item) => client.fetchJson("/api/rpc/openwork.persistent/wake", {
    method: "POST", directory, body: { input },
  });
  for (const revoke of [false, true]) {
    const resting = await create(direct.id);
    action = "rest";
    const start = calls.length;
    const receipt = await send(resting);
    const input = { sessionID: resting.slice(1), turnID: receipt?.id, variant, messageID: "msg_" + "b".repeat(26) };
    await waitFor(async () => {
      const messages = await api(resting + "/message");
      return Array.isArray(messages) && messages.some(message => Array.isArray(message.content) &&
        message.content.some(part => part.name === "openwork_rest" && part.state?.status === "running"));
    }, "rest call");
    assert.equal((await wake({ ...input, text: "No draft content" })).status, 400);
    for (const stale of [{ sessionID: path.slice(1) }, { turnID: "msg_" + "a".repeat(26) },
      { variant: "ow_persist_" + "c".repeat(24) }, { messageID: "msg_" + "_".repeat(26) }]) {
      assert.deepEqual((await wake({ ...input, ...stale })).json, { output: { woke: false } });
    }
    assert.equal(calls.length, start + 1);
    const granted = checks;
    enabled = !revoke;
    const reply = await wake(input);
    assert.equal(reply.status, 200);
    assert.deepEqual(reply.json, { output: { woke: !revoke } });
    assert.ok(checks > granted);
    assert.deepEqual((await wake(input)).json, { output: { woke: false } });
    await complete(resting, revoke ? "interrupted" : "succeeded");
    assert.deepEqual(await api(resting + "/inbox"), []);
    assert.deepEqual((await api(resting))?.model, { providerID: direct.id, id: astra, variant });
    assert.equal(calls.length, start + (revoke ? 1 : 2));
    if (!revoke) {
      const continuation = JSON.stringify(calls[start + 1].body.input);
      assert.match(continuation, /queued for the next turn/);
      assert.ok(!continuation.includes(input.messageID));
      await api(resting + "/model", { model: { providerID: direct.id, id: astra } });
      await api(resting + "/prompt", { id: input.messageID, text: "Local draft after idle.", delivery: "steer" });
      await waitFor(async () => {
        const messages = await api(resting + "/message");
        return calls.length === start + 3 && Array.isArray(messages) && messages[0]?.outcome === "succeeded";
      }, "ordinary follow-up");
      const ordinary = calls[start + 2].body;
      assert.match(JSON.stringify(ordinary.input), /Local draft after idle/);
      assert.doesNotMatch(JSON.stringify(ordinary.reasoning ?? {}), /persistent/);
      assert.equal(ordinary.tools.some(tool => tool.name === "openwork_rest" || tool.type === "clock"), false);
    }
  }
  for (const secret of [denToken, bridge.token, gatewayKey, digest(directKey)]) {
    assert.ok(!(await readFile(join(root, "engine/config/opencode.json"), "utf8")).includes(secret));
  }
});
