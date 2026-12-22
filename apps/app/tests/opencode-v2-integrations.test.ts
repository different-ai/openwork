import { afterEach, expect, spyOn, test } from "bun:test";
import { createClientV2 } from "../src/app/lib/opencode-v2-adapter";

const base = "http://localhost:8787/workspace/test/opencode2";
const directory = "/workspace/test project";
const integrationID = "example";
const attemptID = "con_123";
const client = () => createClientV2(base, directory, { token: "test-token" }).integration;
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test("provider sign-in uses the workspace integration routes for keys, OAuth attempts and disconnect", async () => {
  const seen: { path: string; method: string; body?: unknown }[] = [];
  const answer = { region: "test" };
  const redirect = "http://localhost/callback?code=demo&state=keep";
  spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    expect(url.searchParams.get("location[directory]")).toBe(directory);
    expect(request.headers.get("authorization")).toBe("Bearer test-token");
    seen.push({ path: url.pathname.slice(new URL(base).pathname.length), method: request.method,
      ...(request.body ? { body: await request.json() } : {}) });
    if (request.method === "GET") return Response.json({ data: { status: "pending" } });
    if (url.pathname.endsWith("/connect/oauth")) {
      return Response.json({ data: { attemptID, mode: "auto", paste: true, instructions: "", url: "https://example.com/login" } });
    }
    return new Response(null, { status: 204 });
  });
  const api = client();
  expect((await api.connectKey({ integrationID, key: "sample", answer })).error).toBeUndefined();
  expect((await api.connectOAuth({ integrationID, methodID: "browser", answer })).data).toMatchObject({ attemptID, paste: true });
  expect((await api.oauthStatus({ integrationID, attemptID })).data).toMatchObject({ status: "pending" });
  expect((await api.completeOAuth({ integrationID, attemptID, code: redirect })).error).toBeUndefined();
  expect((await api.cancelOAuth({ integrationID, attemptID })).error).toBeUndefined();
  expect((await api.disconnect({ integrationID })).error).toBeUndefined();
  const prefix = "/api/integration/example";
  expect(seen).toEqual([
    { path: prefix + "/connect/key", method: "POST", body: { key: "sample", answer } },
    { path: prefix + "/connect/oauth", method: "POST", body: { methodID: "browser", answer } },
    { path: prefix + "/connect/oauth/con_123", method: "GET" },
    { path: prefix + "/connect/oauth/con_123/complete", method: "POST", body: { code: redirect } },
    { path: prefix + "/connect/oauth/con_123", method: "DELETE" },
    { path: prefix + "/connections", method: "DELETE" },
  ]);
});

test("an empty catalog during engine startup is retried, but an HTTP failure is returned immediately", async () => {
  const item = { id: "example", name: "Example", methods: [{ type: "key" }], connections: [] };
  const fetch = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ data: [] }))
    .mockResolvedValueOnce(Response.json({ data: [item] }))
    .mockResolvedValueOnce(Response.json({ message: "Access denied" }, { status: 403 }));
  expect((await client().list()).data).toEqual([item]);
  expect((await client().list()).error).toEqual({ message: "Access denied" });
  expect(fetch).toHaveBeenCalledTimes(3);
});

test("an HTML success response cannot report a loaded catalog or a saved key", async () => {
  spyOn(globalThis, "fetch").mockImplementation(async () => new Response("<html>fallback</html>"));
  expect((await client().list()).error).toBeDefined();
  expect((await client().connectKey({ integrationID, key: "sample" })).error).toBeDefined();
  expect((await client().oauthStatus({ integrationID, attemptID })).error).toBeDefined();
});

test("native credential discovery retains direct and mounted targets and scopes a root proxy before sending its token", async () => {
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    expect(url.pathname).toBe("/workspace/selected%20space/opencode2/api/integration");
    expect(url.searchParams.get("location[directory]")).toBe(directory);
    expect(request.headers.get("authorization")).toBe("Bearer selected-token");
    return Response.json({ data: [{ id: "fixture", methods: [], connections: [] }] });
  });
  const root = createClientV2("http://localhost:8787/opencode2", directory, { token: "selected-token" });
  const mounted = createClientV2(base, directory, { token: "selected-token" });
  const direct = createClientV2("http://localhost:4096", directory, { token: "selected-token" });
  expect(root.forProviderWorkspace(null)).toBeNull();
  expect(mounted.forProviderWorkspace("another")).toBeNull();
  expect(mounted.forProviderWorkspace(null)?.client).toBe(mounted);
  expect(direct.forProviderWorkspace(null)?.client).toBe(direct);
  expect(fetch).not.toHaveBeenCalled();
  expect((await root.forProviderWorkspace("selected space")?.integration.list())?.data).toHaveLength(1);
});
