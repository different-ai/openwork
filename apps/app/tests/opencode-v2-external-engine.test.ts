import { afterEach, expect, test } from "bun:test";
import { cloudEngineFetchFor, cloudEngineOperationsFor, isCloudEngineBaseUrl } from "../src/react-app/kernel/cloud-engine";
import { PromptAdmissionUnknownError } from "../src/app/lib/opencode";
import {
  createClientV2,
  setV2ExternalEngine,
  type V2ExternalCreateInput,
  type V2ExternalEngineOperations,
  type V2ExternalPromptInput,
} from "../src/app/lib/opencode-v2-adapter";

const localBase = "http://127.0.0.1:9/workspace/ws_1/opencode2";
const externalBase = "https://den.example.test/v1/external/engine/opencode2";
const originalFetch = globalThis.fetch;
const model = { providerID: "openwork", modelID: "model-a" };
const createModel = { providerID: "openwork", id: "model-a" };
const agents = [{ id: "build", name: "Build", mode: "primary", hidden: false }];

afterEach(() => {
  globalThis.fetch = originalFetch;
  setV2ExternalEngine({ matches: isCloudEngineBaseUrl, fetchFor: cloudEngineFetchFor, operationsFor: cloudEngineOperationsFor });
});

function nativeEngine() {
  const requests: string[] = [];
  const bodies = new Map<string, unknown>();
  const rawBodies: string[] = [];
  const serve: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname.replace(/^.*\/opencode2/, "");
    requests.push(`${request.method} ${path}`);
    if (request.method !== "GET" && request.method !== "DELETE") {
      const body = await request.text();
      rawBodies.push(body);
      bodies.set(`${request.method} ${path}`, JSON.parse(body));
    }
    if (path === "/api/agent") return Response.json({ data: agents });
    if (request.method === "POST" && path === "/api/session") {
      return Response.json({ data: { id: "ses_native", title: "Native", time: { created: 5, updated: 6 } } });
    }
    return Response.json({ data: {} });
  };
  return { requests, bodies, rawBodies, serve };
}

function useGlobalFetch(serve: typeof fetch) {
  Object.defineProperty(globalThis, "fetch", { configurable: true, value: serve });
}

function externalEngine(operations: V2ExternalEngineOperations | null) {
  const native = nativeEngine();
  setV2ExternalEngine({
    matches: (baseUrl) => baseUrl === externalBase,
    fetchFor: (baseUrl) => baseUrl === externalBase ? native.serve : null,
    operationsFor: (baseUrl) => baseUrl === externalBase ? operations : null,
  });
  return native;
}

async function runNativeSequence(baseUrl: string, delivery?: "queue") {
  const client = createClientV2(baseUrl, "/workspace", {});
  const created = await client.session.create({ title: "Plan the week", model: createModel });
  const prompted = await client.session.promptAsync({
    sessionID: "ses_native", messageID: "msg_given", model, agent: "build", system: "Context",
    ...(delivery ? { delivery } : {}),
    parts: [{ type: "text", text: "Hello" }],
  });
  const removed = await client.session.delete({ sessionID: "ses_native" });
  return { created, prompted, removed };
}

const nativeSequence = [
  "POST /api/session",
  "POST /api/session/ses_native/model",
  "GET /api/agent",
  "POST /api/session/ses_native/agent",
  "PUT /api/experimental/session/ses_native/instructions/entries/openwork-context",
  "POST /api/session/ses_native/prompt",
  "DELETE /api/session/ses_native",
];

test("with no external engine create, prompt and delete keep their native request sequence", async () => {
  const native = nativeEngine();
  useGlobalFetch(native.serve);
  const { created, prompted, removed } = await runNativeSequence(localBase);
  expect(native.requests).toEqual(nativeSequence);
  expect(created.data).toMatchObject({ id: "ses_native", title: "Native", time: { created: 5, updated: 6 } });
  expect(prompted.error).toBeUndefined();
  expect(removed.data).toBe(true);
  expect(native.bodies.get("POST /api/session")).toEqual({
    model: { providerID: "openwork", id: "model-a" }, title: "Plan the week", location: { directory: "/workspace" },
  });
  expect(native.bodies.get("POST /api/session/ses_native/prompt")).toMatchObject({ text: "Hello", id: "msg_given", delivery: "steer" });
});

test("an external engine for another base URL leaves the native sequence untouched", async () => {
  let delegated = 0;
  const baseline = nativeEngine();
  useGlobalFetch(baseline.serve);
  await runNativeSequence(localBase);
  externalEngine({
    create: async () => { delegated += 1; return { id: "ses_external", title: "External", time: { created: 1, updated: 1 } }; },
    prompt: async () => { delegated += 1; },
    remove: async () => { delegated += 1; },
  });
  const native = nativeEngine();
  useGlobalFetch(native.serve);
  await runNativeSequence(localBase, "queue");
  expect(native.requests).toEqual(nativeSequence);
  expect(native.rawBodies).toEqual(baseline.rawBodies);
  expect(delegated).toBe(0);
});

test("a matching external engine without operations still uses the native routes through its transport", async () => {
  const native = externalEngine(null);
  await runNativeSequence(externalBase);
  expect(native.requests).toEqual(nativeSequence);
});

test("create, prompt and delete delegate to the external engine and never reach the native routes", async () => {
  const creates: V2ExternalCreateInput[] = [];
  const prompts: V2ExternalPromptInput[] = [];
  const removes: string[] = [];
  const native = externalEngine({
    create: async (input) => { creates.push(input); return { id: "ses_external", title: "Plan the week", time: { created: 10, updated: 11 } }; },
    prompt: async (input) => { prompts.push(input); },
    remove: async (sessionID) => { removes.push(sessionID); },
  });
  const client = createClientV2(externalBase, undefined, {});

  const created = await client.session.create({ title: "Plan the week", model: createModel });
  expect(created.data).toMatchObject({ id: "ses_external", slug: "ses_external", title: "Plan the week", time: { created: 10, updated: 11 } });
  expect(creates).toEqual([{ title: "Plan the week", model }]);

  const prompted = await client.session.promptAsync({
    sessionID: "ses_external", messageID: "msg_given", model, agent: "plan", variant: "high", system: "Local context",
    expectedBindingRevision: "rev-1",
    parts: [
      { type: "text", text: "Read " },
      { type: "file", filename: "notes.txt", mime: "text/plain", url: "data:text/plain;base64,YWJj" },
      { type: "text", text: "this" },
      { type: "text", synthetic: true, text: "Use the attached notes." },
    ],
  });
  expect(prompted.data).toEqual({});
  expect(prompts).toEqual([{
    sessionID: "ses_external", messageID: "msg_given", text: "Read this", context: "Use the attached notes.",
    files: [{ filename: "notes.txt", mime: "text/plain", url: "data:text/plain;base64,YWJj" }],
    agent: "plan", model, variant: "high", expectedBindingRevision: "rev-1",
  }]);

  const removed = await client.session.delete({ sessionID: "ses_external" });
  expect(removed.data).toBe(true);
  expect(removes).toEqual(["ses_external"]);
  expect(native.requests).toEqual([]);
});

test("a prompt without a model or message id is still delegated", async () => {
  const prompts: V2ExternalPromptInput[] = [];
  const native = externalEngine({ prompt: async (input) => { prompts.push(input); } });
  const result = await createClientV2(externalBase, undefined, {}).session.promptAsync({
    sessionID: "ses_external", parts: [{ type: "text", text: "Hello" }],
  });
  expect(result.error).toBeUndefined();
  expect(prompts).toEqual([{ sessionID: "ses_external", text: "Hello", files: [] }]);
  expect(native.requests).toEqual([]);
});

test("operations the external engine does not provide report as unsupported without a request", async () => {
  const native = externalEngine({});
  const client = createClientV2(externalBase, undefined, {});
  const results = [
    await client.session.create({ title: "Plan the week" }),
    await client.session.promptAsync({ sessionID: "ses_external", model, parts: [{ type: "text", text: "Hello" }] }),
    await client.session.delete({ sessionID: "ses_external" }),
  ];
  expect(results.map((result) => result.response.status)).toEqual([501, 501, 501]);
  expect(results.map((result) => result.error)).toMatchObject([
    { name: "UnsupportedInV2Preview", operation: "session.create" },
    { name: "UnsupportedInV2Preview", operation: "session.prompt" },
    { name: "UnsupportedInV2Preview", operation: "session.delete" },
  ]);
  expect(native.requests).toEqual([]);
});

test("linked chats and selected skills are refused before the external engine is asked", async () => {
  let delegated = 0;
  const native = externalEngine({
    create: async () => { delegated += 1; return { id: "ses_external", title: "External", time: { created: 1, updated: 1 } }; },
    prompt: async () => { delegated += 1; },
  });
  const client = createClientV2(externalBase, undefined, {});
  const link = { link: { kind: "side", parentID: "ses_parent" } };
  const linked = await client.session.create({ title: "Side chat", ...link });
  const skilled = await client.session.promptAsync({
    sessionID: "ses_external", model,
    parts: [{ type: "text", synthetic: true, text: "Skill", metadata: { openworkSelectedSkill: { id: "review", name: "review" } } }],
  });
  expect(linked.error).toMatchObject({ name: "UnsupportedInV2Preview", operation: "session.create.link" });
  expect(skilled.error).toMatchObject({ name: "UnsupportedInV2Preview", operation: "skill.attachment" });
  expect(delegated).toBe(0);
  expect(native.requests).toEqual([]);
});

test("an external rejection is returned with its status and an unknown outcome is thrown, neither is retried", async () => {
  let attempts = 0;
  const rejection = Object.assign(new Error("Wait for the current turn to finish before sending another message."), { status: 409 });
  const native = externalEngine({ prompt: async () => { attempts += 1; throw rejection; } });
  const rejected = await createClientV2(externalBase, undefined, {}).session.promptAsync({
    sessionID: "ses_external", model, parts: [{ type: "text", text: "Hello" }],
  });
  expect(rejected.error).toBe(rejection);
  expect(rejected.response.status).toBe(409);
  expect(attempts).toBe(1);

  const unknown = new PromptAdmissionUnknownError({ messageID: "msg_given" });
  externalEngine({ prompt: async () => { attempts += 1; throw unknown; } });
  await expect(createClientV2(externalBase, undefined, {}).session.promptAsync({
    sessionID: "ses_external", messageID: "msg_given", model, parts: [{ type: "text", text: "Hello" }],
  })).rejects.toBe(unknown);
  expect(attempts).toBe(2);
  expect(native.requests).toEqual([]);
});

test("the Cloud client can interrupt and withdraw inbox messages in one call", async () => {
  const cloudBase = "https://den.example.test/v1/cloud/chats/engine/opencode2";
  const ids = ["msg_queued", "msg_missing"];
  const calls: string[] = [];
  const transport: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    calls.push(`${request.method} ${new URL(request.url).pathname}`);
    const body: unknown = await request.json();
    expect(body).toEqual({ withdrawInboxIds: ids });
    return Response.json({ interrupted: true, withdrawnInboxIds: [ids[0]] });
  };
  setV2ExternalEngine({ matches: base => base === cloudBase, fetchFor: () => transport, operationsFor: () => ({ durableInbox: true }) });
  const client = createClientV2(cloudBase, undefined, {});
  expect((await client.interruptWithInbox("ses_native", ids)).data).toEqual({ withdrawnInboxIds: [ids[0]] });
  expect(calls).toEqual(["POST /v1/cloud/chats/engine/opencode2/api/session/ses_native/interrupt"]);
});

test("native V2 rechecks a route before binding a single Persistent prompt and never resends after revocation", async () => {
  const native = nativeEngine();
  const variant = "ow_persist_" + "a".repeat(24);
  const pin = "research:1:" + "a".repeat(64);
  let authorized = true;
  let catalog = [{ id: variant, settings: { openworkPersistent: pin } }];
  let revoke = false;
  let enabled = true;
  const choices = () => [{ id: model.modelID, providerID: model.providerID, enabled,
    variants: [{ id: "high" }, ...catalog] }];
  useGlobalFetch(async (input, init) => {
    const request = new Request(input, init);
    if (request.url.endsWith("/api/model")) return Response.json({ data: choices() });
    if (revoke && request.url.endsWith("/model")) authorized = false;
    return native.serve(request);
  });
  const client = createClientV2(localBase, "/workspace", {});
  const turn = { ...model, pin, variant, current: () => authorized };
  const message = { sessionID: "ses_native", messageID: "msg_persistent", model, agent: "build",
    parts: [{ type: "text", text: "Review" }], variant, persistent: turn };
  const current = await client.config.providers();
  const { getModelBehaviorOptions } = await import("../src/app/lib/model-behavior");
  const { persistentCapability } = await import("../src/app/lib/model-behavior");
  const route = current.data?.providers[0]?.models[model.modelID];
  if (!route) throw new Error("Missing native model contract");
  expect(persistentCapability(route)).toEqual({ pin, variant });
  expect(getModelBehaviorOptions(model.providerID, route).map(choice => choice.value)).toEqual([null, "high"]);
  expect((await client.session.promptAsync(message)).error).toBeUndefined();
  expect(native.bodies.get("POST /api/session/ses_native/model")).toEqual({ model: { ...createModel, variant } });
  expect(native.bodies.get("POST /api/session/ses_native/prompt")).toMatchObject({
    id: "msg_persistent", delivery: "queue", metadata: { openwork: {
      persistentVariant: variant, persistentProviderID: model.providerID, persistentModelID: model.modelID,
    } },
  });
  expect(native.rawBodies.join(" ")).not.toContain(pin);
  expect((await client.session.promptAsync({ ...message, delivery: "steer" })).error).toMatchObject({ operation: "model.persistent" });
  expect((await client.session.promptAsync({ ...message, persistent: undefined })).error).toMatchObject({ operation: "model.persistent" });
  expect((await client.session.setModel({ sessionID: "ses_native", model, variant })).error).toMatchObject({ operation: "model.persistent" });
  enabled = false;
  expect((await client.session.promptAsync(message)).error).toMatchObject({ operation: "model.persistent" });
  enabled = true;
  const correct = catalog;
  catalog = [...correct, ...correct];
  expect((await client.session.promptAsync(message)).error).toMatchObject({ operation: "model.persistent" });
  catalog = [{ id: variant, settings: { openworkPersistent: pin.replace(":1:", ":2:") } }];
  expect((await client.session.promptAsync(message)).error).toMatchObject({ operation: "model.persistent" });
  catalog = correct;
  revoke = true;
  expect((await client.session.promptAsync(message)).error).toMatchObject({ operation: "model.persistent" });
  expect(native.requests.filter(path => path.endsWith("/prompt"))).toHaveLength(1);
  expect((await client.session.promptAsync({ ...message, variant: "high", persistent: undefined })).error).toBeUndefined();
  expect(native.bodies.get("POST /api/session/ses_native/model")).toEqual({ model: { ...createModel, variant: "high" } });
  expect(JSON.stringify(native.bodies.get("POST /api/session/ses_native/prompt"))).not.toContain("persistentVariant");
});

test("a Desktop wake carries only queue identity and cannot send a prompt or change model", async () => {
  const input = { sessionID: "ses_here", turnID: "msg_now", variant: "ow_persist_" + "a".repeat(24), messageID: "msg_" + "b".repeat(26) };
  let attempts = 0;
  useGlobalFetch(async (url, init) => {
    const request = new Request(url, init);
    attempts++;
    expect(request.method).toBe("POST");
    expect(request.url).toBe(localBase + "/api/rpc/openwork.persistent/wake");
    expect(request.headers.get("authorization")).toBe("Bearer test");
    expect(await request.json()).toEqual({ input });
    if (attempts > 1) throw new TypeError("Unavailable");
    return Response.json({ output: { woke: true } });
  });
  const local = createClientV2(localBase, "/workspace", { token: "test" });
  const queued = { ...input, text: "keep this in the composer" };
  expect(await local.wakePersistentRest(queued)).toBe(true);
  expect(await local.wakePersistentRest(queued)).toBe(false);
  expect(await local.wakePersistentRest({ ...input, variant: "high" })).toBe(false);
  expect(await local.wakePersistentRest({ ...input, turnID: input.messageID })).toBe(false);
  expect(await createClientV2(localBase, "/workspace", {}).wakePersistentRest(queued)).toBe(false);
  expect(await createClientV2(localBase.replace("127.0.0.1", "other.example"), "/workspace", { token: "test" }).wakePersistentRest(queued)).toBe(false);
  expect(attempts).toBe(2);
});

test("Desktop binds only the chosen behavior to a prompt and rechecks its pin before every send", async () => {
  const native = nativeEngine();
  const choice = { variant: "ow_behavior_" + "a".repeat(24), behaviorId: "review", label: "Review", pin: "team:1:" + "a".repeat(64) };
  const other = { ...choice, variant: "ow_behavior_" + "b".repeat(24), behaviorId: "quick", label: "Quick" };
  let catalog = [choice, other];
  useGlobalFetch(async (input, init) => {
    const request = new Request(input, init);
    if (request.url.endsWith("/api/model")) return Response.json({ data: [{ id: model.modelID, providerID: model.providerID, enabled: true,
      variants: [{ id: "high" }, ...catalog.map(item => ({ id: item.variant, settings: { openworkBehavior: item } }))] }] });
    return native.serve(request);
  });
  const client = createClientV2(localBase, "/workspace", {});
  const turn = { ...model, ...choice, current: () => true };
  const message = { sessionID: "ses_native", messageID: "msg_review", model, agent: "build",
    parts: [{ type: "text", text: "Review" }], variant: choice.variant, persistent: turn };
  const current = await client.config.providers();
  const route = current.data?.providers[0]?.models[model.modelID];
  if (!route) throw new Error("Missing model");
  const { behaviorCapabilities, getModelBehaviorOptions } = await import("../src/app/lib/model-behavior");
  expect(behaviorCapabilities(route)).toEqual(catalog);
  expect(getModelBehaviorOptions(model.providerID, route).map(option => option.value)).toEqual([null, "high"]);
  expect((await client.session.promptAsync(message)).error).toBeUndefined();
  expect(native.bodies.get("POST /api/session/ses_native/prompt")).toMatchObject({
    metadata: { openwork: { persistentVariant: choice.variant } },
  });
  expect(native.rawBodies.join(" ")).not.toContain(choice.pin);
  for (catalog of [[other], [choice, choice], [{ ...choice, pin: choice.pin.replace(":1:", ":2:") }]]) {
    expect((await client.session.promptAsync(message)).error).toMatchObject({ operation: "model.persistent" });
  }
  expect(native.requests.filter(path => path.endsWith("/prompt"))).toHaveLength(1);
});

test("local Codex offers native Persistent without an extension and drops stale or unsupported selections", async () => {
  const native = nativeEngine();
  const astra = { providerID: "openai", modelID: "gpt-6.3-astra" };
  const persistent = { id: "persistent", settings: { reasoningEffort: "disabled" } };
  const entry = { providerID: astra.providerID, id: astra.modelID, enabled: true,
    variants: [{ id: "high" }, persistent] };
  let catalog = [entry];
  useGlobalFetch(async (input, init) => {
    const request = new Request(input, init);
    if (request.url.endsWith("/api/model")) return Response.json({ data: catalog });
    return native.serve(request);
  });
  const client = createClientV2(localBase, "/workspace", {});
  const { getModelBehaviorOptions } = await import("../src/app/lib/model-behavior");
  const choices = async () => {
    const current = (await client.config.providers()).data?.providers[0];
    return getModelBehaviorOptions(current?.id ?? "", current?.models[catalog[0].id]);
  };
  expect((await choices()).map(option => option.value)).toEqual([null, "high", "persistent"]);
  expect((await choices()).at(-1)?.description).toContain("24 hours");
  const message = { sessionID: "ses_native", model: astra, agent: "build", variant: "persistent",
    parts: [{ type: "text", text: "Review" }] };
  expect((await client.session.setModel(message)).error).toBeUndefined();
  expect((await client.session.promptAsync(message)).error).toBeUndefined();
  expect(native.bodies.get("POST /api/session/ses_native/model")).toEqual({
    model: { providerID: "openai", id: astra.modelID, variant: "persistent" },
  });
  expect(native.rawBodies.join(" ")).not.toContain("persistentVariant");
  for (const override of [{ enabled: false }, { providerID: "ipr_test" }, { id: "gpt-5" },
    { variants: [persistent, persistent] }, { variants: [{ ...persistent, disabled: true }] },
    { variants: [{ id: "persistent" }] }, { variants: [{ id: "high" }] }]) {
    catalog = [{ ...entry, ...override }];
    expect((await choices()).some(option => option.value === "persistent")).toBe(false);
    expect((await client.session.setModel(message)).error).toMatchObject({ operation: "model.persistent" });
    expect((await client.session.promptAsync(message)).error).toMatchObject({ operation: "model.persistent" });
  }
  expect(native.requests.filter(path => path.endsWith("/prompt"))).toHaveLength(1);
  catalog = [entry];
  const external = externalEngine({ prompt: async () => { throw new Error("Unexpected dispatch"); } });
  const cloud = createClientV2(externalBase, "/workspace", {});
  expect((await cloud.session.promptAsync(message)).error).toMatchObject({ operation: "model.persistent" });
  expect((await cloud.session.setModel(message)).error).toMatchObject({ operation: "model.persistent" });
  expect(external.requests).toHaveLength(0);
});
