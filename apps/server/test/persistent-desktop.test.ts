import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { desktopBehaviors } from "../src/opencode-plugins/openwork-persistent-v2.js";
import { renderOpencodeV2Config } from "../src/managed-opencode-v2.js";

const endpoint = "http://127.0.0.1:8000/session";
const origin = new URL(endpoint).origin;
const key = "test-direct-key";
const session = {
  orgId: "org_test", identity: "1".repeat(64), inferenceOrigin: origin, inferenceKey: "ow_local_" + "2".repeat(64),
};
const grant = { pin: "fixture:1:" + "a".repeat(64), variant: "ow_persist_" + "b".repeat(24) };
const direct = {
  ...grant, providerID: "openai", modelID: "gpt-6.3-astra", endpoint: "https://api.openai.com/v1/responses", gateway: false,
  keySha256: createHash("sha256").update(key).digest("hex"),
};
const providerID = "ipr_" + "3".repeat(26);
const gateway = {
  ...grant, providerID, modelID: "gwm_fixture", gateway: true, endpoint: origin + "/api/v1/providers/" + providerID + "/responses",
};

function fixture(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const state = {
    current: null as typeof session | null, identity: session.identity,
    calls: 0, checks: 0, reloads: 0, unavailable: false,
    routes: [direct, gateway] as unknown[],
  };
  const source = desktopBehaviors(endpoint, {
    async fetchSession(_fetch, url) {
      assert.equal(url, endpoint);
      state.calls++;
      return Response.json(state.current);
    },
    async modelBehaviors(_fetch, url) {
      assert.equal(url, endpoint);
      state.checks++;
      if (state.unavailable) throw new Error("offline");
      return Response.json({ identity: state.identity, routes: state.routes });
    },
  });
  const unsubscribe = source.subscribe(() => state.reloads++);
  t.after(unsubscribe);
  async function tick(ms = 2000) {
    await setImmediate();
    t.mock.timers.tick(ms);
    await setImmediate();
  }
  return { state, source, unsubscribe, tick };
}

test("a desktop session endpoint is the sole Persistent plugin option", () => {
  const base = { providers: [], skills: [], persistentPluginDirectory: "/persistent-plugin" };
  assert.equal(renderOpencodeV2Config(base).plugins, undefined);
  const config = renderOpencodeV2Config({ ...base, desktopSession: endpoint });
  assert.deepEqual(config.plugins, [{ package: pathToFileURL(base.persistentPluginDirectory).href, options: { desktopSession: endpoint } }]);
});

test("desktop discovery checks identity locally, publishes changes once and drops unavailable grants", async t => {
  const { state, source, tick, unsubscribe } = fixture(t);
  await tick();
  state.current = { ...session, orgId: "" };
  await tick();
  assert.equal(state.checks, 0);
  state.current = session;
  await tick();
  assert.equal(source.routes.length, 2);
  assert.equal(state.reloads, 1);
  await tick();
  assert.equal(state.checks, 1);
  state.routes.reverse();
  await tick(14_000);
  assert.equal(state.checks, 2);
  assert.equal(state.reloads, 1);
  const old = source.routes[0];
  const permit = () => source.authorize(old, new AbortController().signal);
  assert.ok(await permit());
  assert.equal(state.checks, 3);
  state.unavailable = true;
  assert.equal(await permit(), false);
  assert.deepEqual(source.routes, []);
  assert.equal(state.reloads, 2);
  await tick(30_000);
  assert.equal(state.checks, 4);
  state.unavailable = false;
  state.current = { ...session, identity: "5".repeat(64) };
  await tick();
  assert.deepEqual(source.routes, []);
  assert.equal(await permit(), false);
  state.identity = state.current.identity;
  await tick(60_000);
  assert.equal(source.routes.length, 2);
  assert.equal(await permit(), false);
  const calls = state.calls;
  unsubscribe();
  await tick();
  assert.equal(state.calls, calls);
});

test("a delayed grant from a previous login cannot republish its routes", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let actor = session;
  const delayed = Promise.withResolvers<Response>();
  let checks = 0;
  const source = desktopBehaviors(endpoint, {
    async fetchSession() { return Response.json(actor) },
    async modelBehaviors() {
      if (!checks++) return delayed.promise;
      return Response.json({ identity: actor.identity, routes: [] });
    },
  });
  t.after(source.subscribe(() => assert.fail("Unapproved route published")));
  await setImmediate();
  assert.equal(checks, 1);
  actor = { ...session, identity: "5".repeat(64) };
  t.mock.timers.tick(2000);
  await setImmediate();
  assert.equal(checks, 2);
  delayed.resolve(Response.json({ identity: session.identity, routes: [direct] }));
  await setImmediate();
  assert.deepEqual(source.routes, []);
});

test("only the actor's bound bearer key can authorize a direct or Gateway route", async t => {
  const { state, source, tick } = fixture(t);
  state.current = session;
  state.routes.push({ ...direct, keySha256: undefined }, { ...gateway, endpoint: direct.endpoint }, { ...direct, providerID });
  await tick();
  assert.equal(source.routes.length, 2);
  for (const route of source.routes) {
    const credential = route.gateway ? session.inferenceKey : key;
    const verify = (extra: Record<string, string> = {}) => source.verifyRequest(route, new Request(route.endpoint, {
      method: "POST", headers: { authorization: "Bearer " + credential, ...extra },
    }));
    assert.ok(verify());
    assert.equal(verify({ authorization: "Bearer wrong-key" }), false);
    assert.equal(verify({ authorization: "Bearer " + credential + ", Bearer " + credential }), false);
    for (const name of ["OpenAI-Organization", "OpenAI-Project", "x-api-key", "api-key", "x-goog-api-key"]) {
      assert.equal(verify({ [name]: "override" }), false, name);
    }
    assert.equal(JSON.stringify(route).includes(credential), false);
    assert.equal(JSON.stringify(route).includes(direct.keySha256), false);
    assert.equal(JSON.stringify(route).includes(session.identity), false);
    assert.equal(await source.authorize(route, AbortSignal.abort()), false);
  }
  state.routes = [];
  const [route] = source.routes;
  assert.equal(await source.authorize(route, new AbortController().signal), false);
  assert.deepEqual(source.routes, []);
});
