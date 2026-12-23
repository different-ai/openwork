import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPersonalPagesSection } from "../../_lib/dashboard-navigation";
import { connectedAppName, disconnectApp, loadConnectedApps, loadConnectedAppsAvailability, type ConnectedApp } from "./connected-apps-data";

const app: ConnectedApp = {
  id: "connection/1", name: "Example Agent", clientId: "https://agent.example/app.json",
  organizationId: "example", organizationName: "Example workspace", scopes: ["mcp:read"], connectedAt: "2026-12-01T12:00:00Z",
};

test("the display name prefers the app name, then an HTTPS host, never a raw identifier", () => {
  assert.equal(connectedAppName(app), "Example Agent");
  assert.equal(connectedAppName({ ...app, name: " " }), "agent.example");
  assert.equal(connectedAppName({ name: null, clientId: "http://agent.example" }), "Unnamed app");
  assert.equal(connectedAppName({ name: null, clientId: "app-id" }), "Unnamed app");
});

test("the member list follows opaque cursors in order, even across an empty page", async (t) => {
  const unscoped = { ...app, id: "connection/2", organizationName: null, organizationId: null };
  const last = { ...app, id: "connection/3" };
  const cursors = [null, "page+/=&?", "next"];
  const pages = [
    { items: [app, unscoped], nextCursor: cursors[1] },
    { items: [], nextCursor: cursors[2] },
    { items: [last], nextCursor: null },
  ];
  const { signal } = new AbortController();
  let index = 0;
  t.mock.method(globalThis, "fetch", (path: string, init: RequestInit) => {
    const url = new URL(path, "https://workspace.example");
    assert.equal(url.pathname, "/v1/me/connected-apps");
    assert.equal(url.searchParams.get("limit"), "100");
    assert.equal(url.searchParams.get("cursor"), cursors[index]);
    assert.equal(init.method, "GET");
    assert.equal(init.signal, signal);
    return Response.json(pages[index++]);
  });
  assert.deepEqual(await loadConnectedApps(signal), [app, unscoped, last]);
  assert.equal(index, 3);
});

test("a repeated cursor rejects the whole list instead of following a cycle", async (t) => {
  const cursors = ["first", "second", "first"];
  const fetch = t.mock.method(globalThis, "fetch", () => {
    assert.ok(cursors.length, "no request after a repeated cursor");
    return Response.json({ items: [app], nextCursor: cursors.shift() });
  });
  await assert.rejects(loadConnectedApps(new AbortController().signal), { message: "Couldn’t load your connected apps." });
  assert.equal(fetch.mock.callCount(), 3);
});

test("an aborted list never asks for another page or returns a partial list", async (t) => {
  const controller = new AbortController();
  const fetch = t.mock.method(globalThis, "fetch", () => {
    controller.abort();
    return Response.json({ items: [app], nextCursor: "next" });
  });
  await assert.rejects(loadConnectedApps(controller.signal), { name: "AbortError" });
  assert.equal(fetch.mock.callCount(), 1);
  await assert.rejects(loadConnectedApps(controller.signal), { name: "AbortError" });
  assert.equal(fetch.mock.callCount(), 1);
});

test("a failed or malformed list is not an empty list", async (t) => {
  for (const [status, body] of [[200, {}], [200, { items: [] }], [200, { items: [], nextCursor: 2 }], [200, { items: [{}], nextCursor: null }], [403, { items: [], nextCursor: null }]] as const) {
    const fetch = t.mock.method(globalThis, "fetch", () => Response.json(body, { status }));
    await assert.rejects(loadConnectedApps(new AbortController().signal));
    fetch.mock.restore();
  }
});

test("disconnect sends the encoded row id and only treats 204 as success", async (t) => {
  let status = 204;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "/v1/me/connected-apps/connection%2F1");
    assert.equal(init.method, "DELETE");
    return new Response(null, { status });
  });
  await disconnectApp(app.id);
  status = 404;
  await assert.rejects(disconnectApp(app.id), { message: "Couldn’t disconnect this app. Try again." });
});

test("the personal navigation entry is available on cloud only, without a rollout flag", async (t) => {
  for (const { status, body, visible } of [
    { status: 200, body: { version: 1, deployment: "cloud", features: {} }, visible: true },
    { status: 200, body: { version: 1, deployment: "self_hosted", features: {} }, visible: false },
    { status: 200, body: { version: 1, features: {} }, visible: false },
    { status: 503, body: {}, visible: false },
  ]) {
    const fetch = t.mock.method(globalThis, "fetch", (url: string) => {
      assert.equal(url, "/v1/features");
      return Response.json(body, { status });
    });
    const connectedApps = await loadConnectedAppsAvailability();
    assert.equal(fetch.mock.callCount(), 1);
    const section = buildPersonalPagesSection({ orgSlug: "example", runtimeConfigLoaded: true, connectedApps,
      capabilities: { auditLogs: false, cloud: true, installLinks: false, mcpConnections: true, openworkWeb: false, workflows: false },
    });
    assert.equal(section.label, "Yours");
    assert.equal(section.items.find((item) => item.label === "Connected apps")?.href, visible ? "/dashboard/connected-apps" : undefined);
    fetch.mock.restore();
  }
});
