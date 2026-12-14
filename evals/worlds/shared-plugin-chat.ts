import { readCurrentOrganizationMemberId } from "@openwork/behaviors";
import type { Seed } from "@openwork/env";
import { denForAppWeb, signedInAppWeb } from "./signed-in-app-web.ts";
import { enableOrganizationCapabilities } from "./organization-capabilities.ts";
import { configureProvider } from "./chat.ts";
import { isRecord, itemOf, records, stringField } from "./library.ts";
import { startProviderWitnessProxy } from "./selected-skills.ts";

export async function sharedPluginChat(seed: Seed) {
  const { den, webPort } = await denForAppWeb(seed, { org: {
    name: "Editorial", admin: { name: "Workspace owner" }, members: { editor: { name: "Team editor" } },
  } });
  const editor = den.members.editor;
  if (!editor) throw new Error("Missing editor");
  const orgMembershipId = await readCurrentOrganizationMemberId(editor);
  await enableOrganizationCapabilities(seed, den.admin, { pluginAgents: true });
  const publish = async (name: string, components: unknown[]) => {
    const result = await seed.api(den.admin, "/v1/plugins", { method: "POST", body: JSON.stringify({ name, components }) });
    if (!result.response.ok) throw new Error(`Could not publish ${name}: ${result.response.status}`);
    const id = stringField(itemOf(result.body), "id");
    const grant = await seed.api(den.admin, `/v1/plugins/${id}/access`, { method: "POST", body: JSON.stringify({ orgMembershipId, role: "viewer" }) });
    if (!grant.response.ok) throw new Error(`Could not share ${name}: ${grant.response.status}`);
    return id;
  };
  const plugin = await publish("Writing team", [
    { type: "agent", input: { rawSourceText: "---\nname: Coordinator\nmode: primary\ndescription: Reviews draft notes.\n---\nAsk the reviewer to check the draft." } },
    { type: "agent", input: { rawSourceText: "---\nname: Reviewer\nmode: subagent\ndescription: Checks references.\n---\nCheck the references for broken citations." } },
  ]);
  const contents = await seed.api(den.admin, `/v1/plugins/${plugin}/config-objects`);
  const rows = records(isRecord(contents.body) ? contents.body.items : []).map(item => item.configObject ?? item);
  const worker = stringField(rows.find(row => stringField(row, "title") === "Reviewer"), "id");
  if (!worker) throw new Error("Missing reviewer");
  const prompt = "Draft my weekly note.";
  const reply = "Your weekly note is ready.";
  const child = "Review this note for broken links.";
  const { app, workspace } = await signedInAppWeb(seed, {
    den, webPort, as: "editor", name: "shared-plugin-chat", headless: true, workspacePath: seed.tmpPath("editorial"),
    mocks: { agent: seed.mock({ isolatedProcessEnv: true, agentWorkloads: [
      { promptMarker: prompt, latestUserTurn: true, finalReply: reply, steps: [{ tool: "subagent", arguments: {
        agent: `openwork-cloud-agent-${plugin}-${worker}`, description: "Check references", prompt: child, background: true,
      } }] },
      { promptMarker: child, latestUserTurn: true, finalReply: "References checked.", steps: [] },
      { promptMarker: "References checked.", latestUserTurn: true, finalReply: "The reviewer finished checking the references.", steps: [] },
    ] }) },
  });
  const mock = app.mocks.agent;
  if (!mock) throw new Error("The synthetic model did not start");
  const witness = await startProviderWitnessProxy(mock.url);
  try {
    await configureProvider(seed, app, workspace.workspaceId, "reports", "fixture", {
      enabled_providers: ["reports"], model: "reports/fixture",
      provider: { reports: { name: "Reports fixture", npm: "@ai-sdk/openai-compatible",
        options: { baseURL: `http://127.0.0.1:${witness.port}/v1`, apiKey: "synthetic-reports-key" },
        models: { fixture: { name: "Reports model", tool_call: true, limit: { context: 128000, output: 8192 } } },
      } },
    });
    await publish("Notes toolkit", [
      { type: "skill", input: { rawSourceText: "---\nname: weekly-note\ndescription: Draft a weekly update.\n---\nSummarize the notes." } },
    ]);
    return { app, workspace, prompt, reply, lastTurn: () => {
      const request = witness.providerRequests.at(-1);
      const turn = records(isRecord(request) ? request.messages : []).findLast(message => message.role === "user");
      return JSON.stringify(turn?.content ?? "").slice(0, 160);
    }, observed: () => {
      const calls = witness.providerRequests.map(request => JSON.stringify(request));
      return {
        lead: calls.some(body => body.includes(prompt) && body.includes("Ask the reviewer to check the draft.")),
        worker: calls.some(body => body.includes(child) && body.includes("Check the references for broken citations.")),
      };
    }, [Symbol.asyncDispose]: witness.dispose };
  } catch (error) {
    await witness.dispose();
    throw error;
  }
}
