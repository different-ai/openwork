import { spec } from "@openwork/testkit";
import { automationListSchema, type AutomationProposal } from "@openwork/types/automations";
import { expect } from "vitest";
import { configureProvider } from "../worlds/chat.ts";
import { isRecord, stringField } from "../worlds/library.ts";
import { seededOrganizationId } from "../worlds/organization-capabilities.ts";
import { denForAppWeb, signedInAppWeb } from "../worlds/signed-in-app-web.ts";

const name = "Inventory check";
const instructions = "Count the items in the inventory and report the total in one sentence.";
const timeZone = "America/Phoenix";
const reply = "The inventory check is ready to review.";
const scheduleTime = /10:15\s+AM\s+MST \(once\) · This computer/;
const wait = { timeoutMs: 45_000 };
const reviewSelector = "[data-automation-review]";
const approvalSelector = "[data-create-automation]";

const test = spec.world(async (seed) => {
  const now = Date.now();
  const due = new Date(now + 7 * 86_400_000);
  due.setUTCHours(17, 15, 0, 0);
  const year = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric" });
  const date = new Intl.DateTimeFormat("en-US", {
    timeZone, month: "short", day: "numeric",
    year: year.format(now) === year.format(due) ? undefined : "numeric",
  }).format(due);
  const scheduleLine = `${date} at 10:15 AM MST (once) · This computer`;
  const schedule = { kind: "once", at: due.getTime(), timezone: timeZone } satisfies AutomationProposal["schedule"];
  const prompt = `Schedule an inventory count once, on ${date} at 10:15 AM Phoenix time, using this computer.`;
  const { den, webPort } = await denForAppWeb(seed, {
    org: { name: "Inventory workspace", admin: { name: "Workspace owner" } },
    env: { DEN_AUTOMATIONS_ENABLED: "true", DEN_AUTOMATIONS_RUNTIME_ENABLED: "true" },
    mocks: { agent: seed.mock({ isolatedProcessEnv: true }) },
  });
  const admin = den.admin;
  const organizationId = await seededOrganizationId(seed, admin);
  const model = den.mocks.agent;
  if (!model) throw new Error("The scripted inventory model did not start");
  const modelId = "inventory-model";
  const modelName = "Inventory fixture model";
  const baseURL = `${model.url}/v1`;
  const apiKey = "synthetic-inventory-fixture-key";
  const provider = await seed.api(admin, "/v1/llm-providers", {
    method: "POST",
    body: JSON.stringify({
      name: modelName, source: "custom", allMembers: true, memberIds: [], teamIds: [], apiKey,
      customConfig: {
        id: "inventory-fixture", name: modelName, npm: "@ai-sdk/openai-compatible",
        options: { baseURL }, env: ["INVENTORY_FIXTURE_API_KEY"],
        models: [{ id: modelId, name: modelName, tool_call: true }],
      },
    }),
  });
  const providerId = isRecord(provider.body) ? stringField(provider.body.llmProvider, "id") : "";
  if (provider.response.status !== 201 || !providerId) {
    throw new Error(`Registering the inventory model failed: HTTP ${provider.response.status}`);
  }

  // Advertise desktop placement without polling for runs, as in the sharing proof.
  const runner = await seed.api(admin, "/v1/automation-runners/token", {
    method: "POST",
    body: JSON.stringify({
      runnerId: "inventory-fixture-desktop", protocolVersion: 1, supportedExecutionTargets: ["desktop"],
      appVersion: "1.0.0", platform: "linux", concurrency: 1, capabilities: [],
    }),
  });
  if (runner.response.status !== 200) throw new Error(`Desktop registration failed: HTTP ${runner.response.status}`);

  const proposal: AutomationProposal = {
    name, instructions, schedule, model: { providerId, modelId, variant: null }, executionTarget: "desktop",
  };
  const scripted = await fetch(`${model.url}/admin/agent-workloads`, {
    method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({ workloads: [{
      promptMarker: prompt, latestUserTurn: true, finalReply: reply,
      steps: [{ tool: "execute", arguments: { code: `return await tools.openwork_execute(${JSON.stringify({ id: "automation.propose", args: proposal })});` } }],
    }] }),
  });
  if (!scripted.ok) throw new Error(`Scripting the proposal reply failed: HTTP ${scripted.status}`);
  const { app, workspace } = await signedInAppWeb(seed, {
    den, webPort, name: "automation-schedule-card", workspacePath: seed.tmpPath("automation-schedule-card"),
    engine: "v2", headless: true,
  });
  await configureProvider(seed, app, workspace.workspaceId, providerId, modelId, {
    permission: { execute: "allow", openwork_execute: "allow" },
    enabled_providers: [providerId],
    provider: { [providerId]: {
      npm: "@ai-sdk/openai-compatible", name: modelName,
      options: { baseURL, apiKey }, models: { [modelId]: { name: modelName, tool_call: true } },
    } },
  }, "v2");
  await seed.session(app, { title: "Schedule an inventory check" });
  return { app, admin, organizationId, prompt, schedule, scheduleLine };
}, { resources: { surfaces: ["appWeb"], services: ["den", "mock"] }, timeout: 420_000 });

test("a workspace owner reviews and turns on a one-time Automation from chat", async ({ world, user, probe, step, evidence }) => {
  await user.resizeViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  const card = async (state: "draft" | "scheduled") => {
    const { elements } = await probe.dom(`[data-automation-schedule-card="${state}"]`);
    return elements.map(({ text }) => text.replace(/\s+/g, " "));
  };
  const approvalCount = async () => (await probe.dom(approvalSelector)).elements.length;
  const list = async () => {
    const result = await probe.api(world.admin, "/v1/automations", {
      headers: { "x-openwork-org-id": world.organizationId },
    });
    expect(result.response.status).toBe(200);
    const page = automationListSchema.parse(result.body);
    expect(page.nextCursor).toBeNull();
    return page.items;
  };

  await step("the chat proposes a one-time schedule and says it is not on yet", async () => {
    await user.see("composer", { ...wait, editable: true });
    await user.type("composer", world.prompt);
    await user.press("Enter");
    await user.see({ text: reply }, wait);
    await user.see({ role: "button", label: "Review and turn on" }, wait);
    await user.see({ text: new RegExp(`${scheduleTime.source} · Not on yet`) }, wait);
    await user.notSee({ role: "button", label: "Create and turn on" });
    const cards = await card("draft");
    const approvals = await approvalCount();
    const saved = await list();
    expect(cards).toEqual([expect.stringContaining(`${world.scheduleLine} · Not on yet`)]);
    expect(cards[0]).toContain(name);
    expect(cards[0]).not.toContain(instructions);
    expect(await card("scheduled")).toEqual([]);
    expect(approvals).toBe(0);
    expect(saved).toHaveLength(0);
    evidence.recordAssertionEvidence("The proposed schedule is visible, but it hasn't been turned on",
      `“${name}” · “${world.scheduleLine} · Not on yet”; ${approvals} turn-on buttons in chat and ${saved.length} saved Automations.`,
      cards.length === 1 && approvals === 0 && saved.length === 0);
    await user.screenshot();
  });

  await step("the review dialog shows the instructions and the turn-on button", async () => {
    await user.click({ role: "button", label: "Review and turn on" });
    await user.see({ role: "dialog", label: name }, wait);
    await user.see({ text: instructions }, wait);
    await user.see({ role: "button", label: "Create and turn on" }, wait);
    const enabled = await probe.eventually(
      async () => (await probe.dom(`${reviewSelector} ${approvalSelector}:enabled`)).elements,
      { within: wait.timeoutMs, label: "the turn-on button in the review is enabled", until: buttons => buttons.length === 1 },
    );
    const [dialog] = (await probe.dom(reviewSelector)).elements;
    const approvals = await approvalCount();
    expect(dialog?.text).toContain(instructions);
    expect(approvals).toBe(1);
    expect(enabled.map(button => button.text)).toEqual(["Create and turn on"]);
    evidence.recordAssertionEvidence("Only the review can turn on the Automation",
      `The review shows “${instructions}” and the only turn-on button reads “${enabled[0]?.text}”.`,
      dialog?.text.includes(instructions) === true && approvals === 1 && enabled.length === 1);
    await user.screenshot();
  });

  const created = await step("after: turning it on changes the card to Scheduled message and saves one Automation", async () => {
    await user.click({ role: "button", label: "Create and turn on" });
    await user.see({ role: "button", label: "Scheduled message" }, wait);
    await user.see({ text: scheduleTime }, wait);
    await user.notSee({ role: "dialog", label: name });
    const cards = await card("scheduled");
    const saved = await list();
    expect(cards).toEqual([expect.stringContaining("Scheduled message")]);
    expect(cards[0]).toContain(world.scheduleLine);
    expect(cards[0]).not.toContain("Not on yet");
    expect(saved).toHaveLength(1);
    const [entry] = saved;
    if (!entry) throw new Error("The scheduled Automation was not saved");
    expect(entry.automation).toMatchObject({ name, state: "active", nextDueAt: world.schedule.at });
    expect(entry.revision).toMatchObject({ instructions, schedule: world.schedule });
    evidence.recordAssertionEvidence("The card and the saved Automation agree that it is scheduled",
      `“Scheduled message” · “${world.scheduleLine}”; saved Automations: 0 → ${saved.length}, “${entry.automation.name}” (${entry.automation.state}).`,
      cards.length === 1 && saved.length === 1 && entry.automation.state === "active");
    await user.screenshot();
    return entry.automation;
  });

  await step("after: reloading chat keeps the scheduled card without creating a duplicate", async () => {
    await user.reload();
    await user.see({ role: "button", label: "Scheduled message" }, wait);
    await user.see({ text: scheduleTime }, wait);
    await user.notSee({ role: "button", label: "Review and turn on" });
    const cards = await card("scheduled");
    const saved = await list();
    const sameAutomation = saved.length === 1 && saved[0]?.automation.id === created.id;
    expect(cards).toEqual([expect.stringContaining(world.scheduleLine)]);
    expect(await card("draft")).toEqual([]);
    expect(sameAutomation).toBe(true);
    evidence.recordAssertionEvidence("The same scheduled Automation survives reload",
      `“Scheduled message” remains in chat; saved Automations: 1 → ${saved.length}, ${sameAutomation ? "the same Automation" : "not the same Automation"}.`,
      cards.length === 1 && sameAutomation);
    await user.screenshot();
  });

  await step("the scheduled message opens that Automation's details", async () => {
    await user.click({ role: "button", label: "Scheduled message" });
    await user.see({ role: "heading", label: name }, wait);
    await user.see({ text: instructions }, wait);
    const url = new URL(await probe.url());
    const route = new URL(url.hash.slice(1) || `${url.pathname}${url.search}`, url.origin);
    const opensSavedAutomation = route.pathname === "/automations" && route.searchParams.get("automation") === created.id;
    expect(opensSavedAutomation).toBe(true);
    evidence.recordAssertionEvidence("The link opens the saved Automation, not the list",
      `“${name}” opens with its saved instructions: “${instructions}”. The details point to the same Automation returned by the list.`,
      opensSavedAutomation);
    await user.screenshot();
  });
});
