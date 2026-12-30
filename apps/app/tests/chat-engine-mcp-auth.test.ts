import { expect, test } from "bun:test";
import { createClientV2 } from "../src/app/lib/opencode-v2-adapter";
import { createClient, unwrap } from "../src/app/lib/opencode";
import { authenticateChatMcp, logoutV2Mcp } from "../src/react-app/domains/connections/chat-engine-mcp-auth";

const directory = "/tmp/chat-workspace";
const mount = "/workspace/ws_one/opencode2";
const integrationID = "mcp_notes";
const integration = "/api/integration/" + integrationID;
const oauth = integration + "/connect/oauth";

function fixture(
  outcome: "connected" | "failed" | "cancel" | "unavailable" | "pending" | "other" = "connected",
  oauthStartError?: string,
) {
  const calls: string[] = [];
  const opened: string[] = [];
  const controller = new AbortController();
  let connected = false;
  let polls = 0;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname.slice(mount.length);
    calls.push(request.method + " " + url.pathname);
    if (path === "/mcp" || path === "/mcp/notes/auth/authenticate") {
      return Response.json(path === "/mcp" ? { notes: { status: "connected" } } : { status: "connected" });
    }
    const data = (value: unknown) => Response.json({ data: value });
    if (path === "/api/mcp") return data([{ name: "notes", integrationID, status: { status: connected ? "connected" : "needs_auth" } }]);
    if (path === integration) return data({
      id: integrationID, metadata: { source: outcome === "other" ? "provider" : "mcp" }, methods: [{ type: "oauth", id: "browser" }],
    });
    if (path === oauth && request.method === "POST" && url.searchParams.get("location[directory]") === directory
        && (await request.json()).methodID === "browser") {
      if (oauthStartError) {
        return Response.json({
          _tag: "InvalidRequestError", kind: "integration_authorization", message: oauthStartError,
        }, { status: 400 });
      }
      return data({ attemptID: "attempt", url: "https://example.org/sign-in", mode: "auto" });
    }
    if (path === oauth + "/attempt" && request.method === "GET") {
      if (outcome === "pending" && polls++ === 0) return data({ status: "pending" });
      if (outcome === "failed") return data({ status: "failed", message: "Sign-in declined" });
      connected = outcome === "connected" || outcome === "pending";
      return data({ status: "complete" });
    }
    if (request.method === "DELETE" && (path === oauth + "/attempt" || path === integration + "/connections")) {
      connected = false;
      return new Response(null, { status: 204 });
    }
    return new Response("unexpected", { status: 404 });
  } });
  const base = "http://127.0.0.1:" + server.port;
  const client = createClientV2(base + mount, directory, { token: "test" });
  const open = async (url: string) => {
    opened.push(url);
    if (outcome === "cancel") controller.abort();
  };
  return {
    client, calls, opened,
    signIn: () => authenticateChatMcp(client, "notes", directory, open, controller.signal),
    legacy: () => authenticateChatMcp(createClient(base + mount, directory), "notes", directory, open, controller.signal),
    close: () => server.stop(true),
  };
}

test("a connected legacy MCP cannot satisfy v2 sign-in or sign-out", async () => {
  const f = fixture();
  try {
    expect(unwrap(await f.client.mcp.status({ directory })).notes.status).toBe("needs_auth");
    expect((await f.signIn()).status).toBe("connected");
    expect(f.opened).toEqual(["https://example.org/sign-in"]);
    await logoutV2Mcp(f.client, "notes");
    expect(unwrap(await f.client.mcp.status({ directory })).notes.status).toBe("needs_auth");
    expect(f.calls).toContain("DELETE " + mount + integration + "/connections");
    expect(f.calls.every(call => call.includes(mount + "/api/"))).toBe(true);
  } finally { f.close(); }
});

test("closing the browser flow cancels its native attempt", async () => {
  const f = fixture("cancel");
  try {
    await expect(f.signIn()).rejects.toThrow();
    expect(f.calls).toContain("DELETE " + mount + oauth + "/attempt");
  } finally { f.close(); }
});

test("failed authorization never falls back to the connected legacy engine", async () => {
  const f = fixture("failed");
  try { await expect(f.signIn()).rejects.toThrow("Sign-in declined"); } finally { f.close(); }
});

test("a provider that refuses dynamic registration directs users to configure a client ID", async () => {
  const f = fixture("unavailable", 'Dynamic Client Registration rejected (HTTP 400): {"error":"invalid_client_metadata","error_description":"Dynamic registration is not available for this client."}');
  try {
    const status = await f.signIn();
    expect(status.status).toBe("needs_client_registration");
    expect(status).toHaveProperty("error", expect.stringContaining("OAuth client ID"));
    expect(f.opened).toEqual([]);
  } finally { f.close(); }
});

test("other registration failures retain their original error", async () => {
  const f = fixture("unavailable", 'Dynamic Client Registration rejected (HTTP 400): {"error":"invalid_redirect_uri"}');
  try {
    await expect(f.signIn()).rejects.toThrow("invalid_redirect_uri");
    expect(f.opened).toEqual([]);
  } finally { f.close(); }
});

test("successful authorization still requires a connected MCP", async () => {
  const f = fixture("unavailable");
  try { expect((await f.signIn()).status).toBe("needs_auth"); } finally { f.close(); }
});

test("older engines retain their own authentication flow", async () => {
  const f = fixture();
  try {
    expect((await f.legacy()).status).toBe("connected");
    expect(f.opened).toEqual([]);
  } finally { f.close(); }
});

test("a pending browser sign-in continues the same attempt", async () => {
  const f = fixture("pending");
  try {
    expect((await f.signIn()).status).toBe("connected");
    expect(f.opened).toHaveLength(1);
    expect(f.calls.filter(call => call === "GET " + mount + oauth + "/attempt")).toHaveLength(2);
  } finally { f.close(); }
});

test("a non-MCP integration cannot receive sign-in or sign-out requests", async () => {
  const f = fixture("other");
  try {
    await expect(f.signIn()).rejects.toThrow();
    await expect(logoutV2Mcp(f.client, "notes")).rejects.toThrow();
    expect(f.calls.every(call => call.startsWith("GET "))).toBe(true);
  } finally { f.close(); }
});
