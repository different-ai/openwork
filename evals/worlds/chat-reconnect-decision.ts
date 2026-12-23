import { connect, debuggerUrlFor, evaluate, listTargets } from "@openwork/cdp";
import type { Place, Seed } from "@openwork/env";
import { parityRecord } from "./engine-gateway-parity.ts";
import { engineConnectorNeedsSignIn } from "./engine-connectors-parity.ts";

/** A member's real OAuth connection that stops working after the app last saw it connected. */
export async function chatReconnectDecision(seed: Seed, context: { place: Place }) {
  await using setup = new AsyncDisposableStack();
  const base = setup.use(await engineConnectorNeedsSignIn(seed, context));
  if (base.engine !== "v2") throw new Error("The reconnect decision proof requires --engine v2");
  await base.den.mocks.notion.configureOAuthCallback({ issueRefreshToken: false });
  const turn = async (title: string, prompt: string, reply: string) => ({ prompt, reply, ...await seed.session(base.app, { title }) });
  const turns = {
    connect: await turn("Read the roadmap", "Read the roadmap page for me.", "The roadmap page is open."),
    reconnect: await turn("Read the budget", "Read the budget page for me.", "The budget page is open."),
    skip: await turn("Read the agenda", "Read the agenda page for me.", "I left the agenda page out."),
  };
  const search = { query: "Notion search pages", type: "mcp", limit: 1 };
  const resources = setup.move();
  return {
    app: base.app, turns, notionSignedIn: base.notionSignedIn, returnToOpenWork: base.returnToOpenWork,
    /** The provider rejects the saved sign-in, and there is nothing to renew it with. */
    expireSignIn: () => base.den.mocks.notion.resetOAuth(),
    signIns: async () => (await base.den.mocks.notion.requests()).filter(request => request.path === "/authorize").length,
    /** The person confirms the connection in the browser tab, and Den saves the new sign-in. */
    async signedInSince(iso: string) {
      await base.den.mocks.notion.authorizeRequestSince(iso, { timeoutMs: 60_000 });
      const deadline = Date.now() + 60_000;
      while (Date.now() < deadline) {
        const listed = parityRecord((await seed.api(base.den.admin, "/v1/mcp-connections?scope=usable")).body).connections;
        const notion = Array.isArray(listed) ? listed.map(parityRecord).find(entry => entry.name === "Notion") : undefined;
        if (typeof notion?.connectedAt === "string" && notion.connectedAt >= iso) return;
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
