import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { denForAppWeb, signedInAppWeb } from "../worlds/signed-in-app-web.ts";
import { configureProvider } from "../worlds/chat.ts";

const prompt = "Show the launch tasks, status and owners in a table.";
const reply = "## Launch review\n\n| Task | Status | Owner |\n| --- | --- | --- |\n| Review checkout | Blocked | Design |\n| Prepare notes | Ready | Product |\n| Confirm dates | Ready | Product |\n\nOnly checkout needs a decision.";
const wait = { timeoutMs: 35_000 };
const test = spec.world(async seed => {
  const { den, webPort } = await denForAppWeb(seed, {
    web: false, org: { name: "Test workspace", admin: { name: "Workspace owner" }, members: { member: { name: "Project member" } } },
    mocks: { issues: seed.mock({ allowUnauthenticatedMcp: true }) },
    env: { DEN_DEPLOYMENT: "cloud", DEN_DASHBOARDS_ENABLED: "true", DEN_APP_MCP_SERVERS_ENABLED: "true" },
  });
  const feature = await seed.api(den.admin, "/v1/admin/features/onboardingImprovement", { method: "PUT", body: JSON.stringify({ enabled: true }) });
  if (!feature.response.ok) throw new Error(`Could not enable first use: ${feature.response.status}`);
  const agent = seed.mock({ isolatedProcessEnv: true, agentWorkloads: [{ promptMarker: prompt, latestUserTurn: true, steps: [], finalReply: reply }] });
  const host = crypto.randomUUID();
  const { app, workspace } = await signedInAppWeb(seed, { den, webPort, name: "first-use-member", as: "member", workspacePath: seed.tmpPath("member-project"),
    env: { OPENWORK_HOST_TOKEN: host, VITE_OPENWORK_HOST_TOKEN: host }, engine: "v2", headless: true, mocks: { agent } });
  const witness = app.mocks.agent;
  if (!witness) throw new Error("The local model did not start");
  await configureProvider(seed, app, workspace.workspaceId, "local-review", "review", { provider: { "local-review": {
    npm: "@ai-sdk/openai-compatible", name: "Local review", options: { baseURL: `${witness.url}/v1`, apiKey: "local-fixture" }, models: { review: { name: "Review model" } },
  } } }, "v2");
  return { app, den, home: `${app.webUrl}/workspace/${encodeURIComponent(workspace.workspaceId)}/session` };
}, { timeout: 360_000, resources: { surfaces: ["appWeb"], services: ["den", "mock"] } });

const button = (label: string) => ({ role: "button", label } as const);

test("a member sees a plain table and a live artifact suggestion after connecting an app", async ({ user, world, probe, evidence, step }) => {
  await user.resizeViewport({ width: 1240, height: 860, deviceScaleFactor: 1 });
  await step("before: the member starts with chat, not an admin checklist", async () => {
    await user.navigate(world.home);
    await user.see("composer", wait);
    await user.see({ text: "Connect an app" }, wait);
    const hidden = (await probe.dom('[data-testid="activation-card"]')).elements.length === 0;
    evidence.recordAssertionEvidence("Setup waits for an answer", `Checklist hidden: ${hidden}`, hidden);
    expect(hidden).toBe(true);
    await user.screenshot();
  });
  await step("after: the completed table has no snapshot actions and setup is optional", async () => {
    await user.type("composer", prompt);
    await user.press("Enter");
    await user.see({ text: "Review checkout" }, wait);
    await user.see({ testId: "activation-card" }, wait);
    await user.notSee(button("Make tracker"));
    await user.notSee({ role: "link", label: "Open tracker" });
    await user.click({ testId: "activation-card" });
    await user.see({ testId: "activation-popover" }, wait);
    const card = (await probe.dom('[data-testid="activation-popover"]')).elements[0]?.text ?? "";
    const ok = !card.includes("Invite a teammate") && card.includes("Artifacts") && !card.includes("Share a provider");
    evidence.recordAssertionEvidence("Member setup omits admin tasks", card, ok);
    expect(ok).toBe(true);
    await user.screenshot();
    await user.press("Escape");
  });
  await step("a request goes to the admin without enabling a connector", async () => {
    await user.click(button("Library"));
    await user.see(button("Request access to Microsoft 365"), wait);
    await user.click(button("Request access to Microsoft 365"));
    await user.click(button("Send request"));
    await user.see({ text: "Requested" }, wait);
    const queue = await probe.api(world.den.admin, "/v1/mcp-connections/access-requests?scope=admin");
    const received = JSON.stringify(queue.body).includes("microsoft-365") && JSON.stringify(queue.body).includes("pending");
    evidence.recordAssertionEvidence("The request reached the admin inbox", `Pending Microsoft 365 request: ${received}`, received);
    expect(received).toBe(true);
    await user.screenshot();
  });
  await step("an added app returns the member to chat with an unsent question", async () => {
    await user.navigate(world.home);
    await user.see({ text: "Connect an app" }, wait);
    await user.click({ text: "Connect an app" });
    await user.see(button("Add custom connector"), wait);
    await user.click(button("Add custom connector"));
    await user.type({ placeholder: "e.g. Team wiki" }, "Notion");
    await user.type({ placeholder: "https://mcp.example.com/mcp" }, world.den.mocks.issues.mcpUrl);
    await user.click(button("Add and sign in"));
    await user.see({ text: "Notion is ready to add" }, wait);
    await user.click(button("Continue"));
    const composer = await probe.eventually(() => probe.composer(), {
      within: 25_000, label: "Notion question in a new draft", until: state => state.draftText.includes("outreach in Notion"),
    });
    await user.see({ text: "Build a Notion outreach tracker" }, wait);
    const ok = composer.draftText.includes("live artifact") && composer.userMessageCount === 0;
    evidence.recordAssertionEvidence("The question is ready, not sent", `Draft: ${composer.draftText}, sent: ${composer.userMessageCount}`, ok);
    expect(ok).toBe(true);
    await user.screenshot();
  });
});
