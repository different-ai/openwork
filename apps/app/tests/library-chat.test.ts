import { afterEach, expect, test } from "bun:test";
import { pluginAgentId } from "@openwork/types/plugin-agents";
import { createClientV2, mapV2Agent } from "../src/app/lib/opencode-v2-adapter";
import { agentDisplayName } from "../src/react-app/kernel/capability-draft";
import { isLibraryAgent, libraryAgentsFromOpencode } from "../src/react-app/domains/settings/library";
import { libraryChatDraft, pluginChat } from "../src/react-app/domains/settings/library-chat";
import { consumePendingChatSeed, setPendingChatSeed } from "../src/react-app/domains/session/chat/pending-chat-seed";
import { buildPlusMenuModel } from "../src/react-app/domains/session/surface/composer/composer-plus-menu-model";
import { composerPillPromptParts, parseComposerPillToken } from "../src/react-app/domains/session/surface/composer/composer-pills";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

function fixtureClient(handler: (request: Request) => Promise<Response>) {
  Object.defineProperty(globalThis, "fetch", { configurable: true, value: (input: RequestInfo | URL, init?: RequestInit) => handler(new Request(input, init)) });
  return createClientV2("http://localhost:9/opencode2", "/work", { token: "test" });
}

const pluginId = "plg_demo";
const base = { configObjectId: "cob_draft", path: "openwork-connect://library/plg_demo/cob_draft", versionId: null, updatedAt: null };
const skill = { ...base, objectType: "skill", skillOrigin: "openwork-connect" as const, title: "Draft | text", skillTrigger: "write",
  marketplaceName: "Team", connectCapabilityName: "plugin:plg_demo:cob_draft" };
const model = { providerID: "provider", modelID: "model" };

test("Library skill, plugin and file Chat use the same Connect identity, never a local lookup", async () => {
  const direct = libraryChatDraft({ skills: [{ name: skill.title, trigger: skill.skillTrigger, origin: skill.skillOrigin, marketplaceName: skill.marketplaceName, connectCapabilityName: skill.connectCapabilityName }] });
  expect(direct).toBe("[connect-skill write|Draft %7C text|Team|plugin:plg_demo:cob_draft] ");
  expect(libraryChatDraft(pluginChat([skill], []))).toBe(direct);
  expect(libraryChatDraft({ skills: [{ name: "local" }] })).toBe("[skill local] ");
  const pill = parseComposerPillToken(direct.trim());
  if (!pill) throw new Error("missing composer pill");
  const paths: string[] = [];
  const client = fixtureClient(async request => {
    paths.push(new URL(request.url).pathname);
    return new Response(null, { status: 204 });
  });
  const sent = await client.session.promptAsync({ sessionID: "ses_new", model, parts: [...composerPillPromptParts(pill), { type: "text", text: "Draft a note" }] });
  expect(sent.error).toBeUndefined();
  expect(paths.some(path => path.endsWith("/api/skill"))).toBe(false);
  expect(paths.some(path => path.endsWith("/prompt"))).toBe(true);
});

test("Library and plugin menu choose only a primary agent and keep the native ID separate from its label", () => {
  const files = ["lead", "helper"].map(title => ({ ...base, title, objectType: "agent", configObjectId: `cob_${title}`, agentId: pluginAgentId(pluginId, `cob_${title}`) }));
  const agents = files.map((file, i) => mapV2Agent({ id: file.agentId, name: file.title, mode: i ? "subagent" : "primary" })!);
  const library = libraryAgentsFromOpencode(agents);
  const chat = pluginChat(files, library);
  expect(chat.agent).toBe(files[0]!.agentId);
  expect(pluginChat([files[1]!], library).agent).toBeUndefined();
  expect(pluginChat(files, []).agent).toBeUndefined();
  expect(pluginChat(files, library.map(a => ({ ...a, mode: "primary" }))).agent).toBeUndefined();
  expect(agentDisplayName(agents[0]!)).toBe("lead");
  const menu = buildPlusMenuModel({ view: { kind: "plugin", pluginId }, agents: agents.filter(isLibraryAgent).map(a => ({ name: a.name, label: agentDisplayName(a), selected: false })),
    plugins: [{ pluginId, marketplaceId: null, name: "Writing", description: null, updatedAt: null, importedAt: null, files }],
    skills: [], connectors: [], commands: [], files: [], recentIds: [], query: "" });
  expect(menu.groups[0]?.items.map(item => item.label)).toEqual(["lead"]);
  setPendingChatSeed(libraryChatDraft(chat), chat.agent);
  expect(consumePendingChatSeed()).toEqual({ draft: "", agent: files[0]!.agentId });
  expect(consumePendingChatSeed()).toBeNull();
});

test("a revoked selection never silently falls back to Build", async () => {
  const id = pluginAgentId(pluginId, "cob_lead");
  let granted = true;
  let sent = 0;
  const client = fixtureClient(async request => {
    const path = new URL(request.url).pathname;
    if (path.endsWith("/api/agent")) return Response.json({ data: [{ id: "build", mode: "primary" }, ...(granted ? [{ id, mode: "primary" }] : [])] });
    if (path.endsWith("/prompt")) sent++;
    return new Response(null, { status: 204 });
  });
  const send = () => client.session.promptAsync({ sessionID: "ses_new", model, agent: id, parts: [{ type: "text", text: "Review" }] });
  expect((await send()).error).toBeUndefined();
  granted = false;
  expect((await send()).error).toMatchObject({ name: "AgentUnavailable" });
  expect(sent).toBe(1);
});
