import { createHash } from "node:crypto";
import { createServer, request } from "node:http";
import { connect, debuggerUrlFor, evaluate, listTargets } from "@openwork/cdp";
import type { Place, Seed } from "@openwork/env";
import type { MockMcpHandle } from "@openwork/labs";
import { parityRecord } from "./engine-gateway-parity.ts";
import { engineConnectorNeedsSignIn } from "./engine-connectors-parity.ts";
import { close, listen, sendJson } from "./openwork-server-cli.ts";

const STALE_TOKEN_ERROR = "API token has expired or the request contains an invalid API token";

/** Keep OAuth in the existing mock; only the old token gets the provider's plain HTTP 403. */
async function staleTokenResource(mock: MockMcpHandle) {
  let expiredId: string | undefined;
  let rejections = 0;
  let url: string;
  const metadataPath = "/.well-known/oauth-protected-resource";
  const server = createServer((incoming, response) => {
    const path = new URL(incoming.url ?? "/", "http://fixture.invalid").pathname;
    if ([metadataPath, `${metadataPath}/mcp`, `/mcp${metadataPath}`].includes(path)) {
      return sendJson(response, 200, { resource: `${url}/mcp`, authorization_servers: [mock.url] });
    }
    if (path !== "/mcp") return sendJson(response, 404, { error: "Unexpected mock MCP route" });
    const bearer = /^Bearer (.+)$/i.exec(incoming.headers.authorization ?? "")?.[1];
    const tokenId = bearer && createHash("sha256").update(bearer).digest("hex").slice(0, 12);
    if (expiredId && tokenId === expiredId) {
      incoming.resume();
      rejections++;
      return sendJson(response, 403, { error: STALE_TOKEN_ERROR });
    }
    const target = new URL(mock.mcpUrl);
    const upstream = request(target, { method: incoming.method, headers: { ...incoming.headers, host: target.host } }, result => {
      const headers = { ...result.headers };
      if (result.statusCode === 401) headers["www-authenticate"] = `Bearer resource_metadata="${url}${metadataPath}"`;
      response.writeHead(result.statusCode ?? 502, headers);
      result.pipe(response);
    });
    upstream.on("error", () => {
      if (response.headersSent) response.destroy();
      else sendJson(response, 502, { error: "Mock MCP resource unavailable" });
    });
    incoming.on("aborted", () => upstream.destroy());
    incoming.pipe(upstream);
  });
  url = await listen(server);
  return {
    mcpUrl: `${url}/mcp`,
    reject(tokenId: string) { expiredId = tokenId; },
    rejections: () => rejections,
    [Symbol.asyncDispose]: () => close(server),
  };
}

/** A member's real OAuth connection that stops working after the app last saw it connected. */
export async function chatReconnectDecision(seed: Seed, context: { place: Place }) {
  await using setup = new AsyncDisposableStack();
  let resource: Awaited<ReturnType<typeof staleTokenResource>> | undefined;
  const base = setup.use(await engineConnectorNeedsSignIn(seed, context, {
    async resourceUrl(mock) {
      resource = setup.use(await staleTokenResource(mock));
      return resource.mcpUrl;
    },
  }));
  if (!resource) throw new Error("Missing OAuth resource fixture");
  const staleResource = resource;
  const mock = base.den.mocks.notion;
  if (base.engine !== "v2") throw new Error("The reconnect decision proof requires --engine v2");
  await mock.configureOAuthCallback({ issueRefreshToken: false });
  const turn = async (title: string, prompt: string, reply: string) => ({ prompt, reply, ...await seed.session(base.app, { title }) });
  const turns = {
    connect: await turn("Read the roadmap", "Read the roadmap page for me.", "The roadmap page is open."),
    reconnect: await turn("Read the budget", "Read the budget page for me.", "The budget page is open."),
    staleToken: await turn("Read the notes", "Read the meeting notes for me.", "The meeting notes are open."),
    skip: await turn("Read the agenda", "Read the agenda page for me.", "I left the agenda page out."),
  };
  const search = { query: "Notion search pages", type: "mcp", limit: 1 };
  const connectedAt = async () => {
    const listed = parityRecord((await seed.api(base.den.admin, "/v1/mcp-connections?scope=usable")).body).connections;
    const notion = Array.isArray(listed) ? listed.map(parityRecord).find(entry => entry.name === "Notion") : undefined;
    return typeof notion?.connectedAt === "string" ? notion.connectedAt : null;
  };
  const resources = setup.move();
  return {
    app: base.app, turns, connectedAt, notionSignedIn: base.notionSignedIn, returnToOpenWork: base.returnToOpenWork,
    /** The provider rejects the saved sign-in, and there is nothing to renew it with. */
    expireSignIn: () => mock.resetOAuth(),
    /** Change only the provider's response to the latest grant; leave Den's saved account intact. */
    async rejectSavedToken() {
      const grant = (await mock.requests()).findLast(entry => entry.path === "/token" && entry.grantType === "authorization_code" && entry.status === 200);
      if (!grant?.tokenId || grant.refreshTokenIssued !== false) throw new Error("Expected a saved access token without a refresh token");
      staleResource.reject(grant.tokenId);
    },
    staleTokenRejections: staleResource.rejections,
    signIns: async () => (await mock.requests()).filter(entry => entry.method === "GET" && entry.path === "/authorize").length,
    /** The person confirms the connection in the browser tab, and Den saves the new sign-in. */
    async signedInSince(iso: string) {
      await mock.authorizeRequestSince(iso, { timeoutMs: 60_000 });
      const deadline = Date.now() + 60_000;
      while (Date.now() < deadline) {
        const saved = await connectedAt();
        if (saved && saved >= iso) return;
        const tab = (await listTargets(base.app.handle.cdpUrl)).find(entry => entry.type === "page" && entry.title.startsWith("Confirm this connection"));
        if (tab) {
          const page = await connect(debuggerUrlFor(base.app.handle.cdpUrl, tab));
          try {
            await evaluate(page, () => document.querySelector<HTMLButtonElement>('form button[type="submit"]')?.click());
          } finally { page.close(); }
        }
        await new Promise<void>(resolve => setTimeout(resolve, 1_000));
      }
      throw new Error("Den did not save the new sign-in.");
    },
    async prepare(turn: { prompt: string; reply: string }) {
      await base.prepareTurn(turn.prompt, turn.reply, [
        { tool: "execute", arguments: { code: `
          const found = await tools["openwork-cloud"].search_capabilities(${JSON.stringify(search)});
          const result = typeof found === "string" ? JSON.parse(found) : found;
          const catalog = result.matches ? result : JSON.parse(result.content[0].text);
          try { return await tools["openwork-cloud"].execute_capability({ name: catalog.matches[0].name, body: {} }); } catch (error) { return String(error); }
        ` } },
        { tool: "question", arguments: { questions: [{ header: "Connection", question: "Connect Notion to continue?", multiple: false, custom: false, options: [
          { label: "Authenticate", description: "Connect this account to continue." },
          { label: "Skip", description: "Continue without this connection." },
        ] }] } },
      ]);
    },
    async [Symbol.asyncDispose]() { await resources.disposeAsync(); },
  };
}
