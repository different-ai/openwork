import type { Seed } from "@openwork/env";
import { spec } from "@openwork/testkit";
import type { AutomationDesktopRunnerResult } from "@openwork/types/automations";
import { expect } from "vitest";
import { isRecord, records } from "../worlds/library.ts";
import { denForAppWeb, signedInAppWeb } from "../worlds/signed-in-app-web.ts";

const instructionText = "Count each item in the inventory.";
const connectionId = "emc_inventoryproof0001";
const pageId = "00000000-0000-4000-8000-000000000123";
const toolName = "notion-update-page";
const rawIds = [connectionId, pageId, toolName];
const instructions = `${instructionText}\nUse ${toolName} with connection ${connectionId} and page ${pageId}.`;
const resultSummary = "Counted 12 items.";
const connectionName = "Inventory Notion";
const failureCode = "connection_action_required";
const reconnectLabel = `Reconnect ${connectionName}`;
const within = { timeoutMs: 30_000 };

type Completion = Pick<AutomationDesktopRunnerResult, "status" | "resultSummary" | "error">;

const test = spec.world(async (seed: Seed) => {
  const { den, webPort } = await denForAppWeb(seed, {
    org: { name: "Inventory run workspace", admin: { name: "Workspace owner" } },
    env: {
      DEN_AUTOMATIONS_ENABLED: "true",
      DEN_AUTOMATIONS_RUNTIME_ENABLED: "true",
      DEN_AUTOMATIONS_POLL_INTERVAL_MS: "1000",
    },
  });

  const post = async (path: string, body: unknown, status: number, label: string) => {
    const reply = await seed.api(den.admin, path, { method: "POST", body: JSON.stringify(body) });
    if (reply.response.status !== status || !isRecord(reply.body)) throw new Error(`${label}: HTTP ${reply.response.status}`);
    return reply.body;
  };
  const modelId = "inventory-fixture";
  const { llmProvider } = await post("/v1/llm-providers", {
    name: "Fixture model", source: "custom", allMembers: true, memberIds: [], teamIds: [], apiKey: "synthetic-automation-key",
    customConfig: {
      id: "inventory-fixture", name: "Fixture model", npm: "@ai-sdk/openai-compatible",
      options: { baseURL: "http://127.0.0.1:9/v1" }, env: ["AUTOMATION_FIXTURE_API_KEY"],
      models: [{ id: modelId, name: "Fixture model", tool_call: true }],
    },
  }, 201, "Register fixture model");
  if (!isRecord(llmProvider) || typeof llmProvider.id !== "string") throw new Error("Fixture model missing");
  const providerId = llmProvider.id;
  const { token } = await post("/v1/automation-runners/token", {
    runnerId: "inventory-fixture-desktop", protocolVersion: 1, supportedExecutionTargets: ["desktop"],
    appVersion: "1.0.0", platform: "linux", concurrency: 1, capabilities: [],
  }, 200, "Register fixture desktop");
  if (typeof token !== "string") throw new Error("Runner registration is missing a token");

  const runnerPost = async (runId: string, action: "claim" | "events" | "complete", body?: unknown) => {
    const response = await fetch(`${den.ref.apiUrl}/v1/automation-runs/${runId}/${action}`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error(`Runner ${action}: HTTP ${response.status}`);
    const payload: unknown = await response.json();
    return payload;
  };

  const completeScheduledRun = async (name: string, completion: Completion) => {
    const { automation } = await post("/v1/automations", {
      name, instructions,
      schedule: { kind: "once", at: Date.now() + 5_000, timezone: "UTC" },
      model: { providerId, modelId },
    }, 201, "Create Automation");
    if (!isRecord(automation) || typeof automation.id !== "string") throw new Error("Automation missing");
    const automationId = automation.id;
    const scheduledRun = async () => {
      const history = await seed.api(den.admin, `/v1/automations/${automationId}/runs`);
      if (!history.response.ok || !isRecord(history.body)) throw new Error(`Read run history: HTTP ${history.response.status}`);
      return records(history.body.items).find((run) => run.trigger === "scheduled");
    };
    await expect.poll(scheduledRun, { timeout: 45_000, interval: 500 }).toMatchObject({ status: "queued" });
    const runId = (await scheduledRun())?.id;
    if (typeof runId !== "string") throw new Error("Scheduled run missing");

    const claim = await runnerPost(runId, "claim");
    if (!isRecord(claim) || !isRecord(claim.assignment) || typeof claim.assignment.attempt !== "number") throw new Error("Run was not assigned");
    const attempt = claim.assignment.attempt;
    await runnerPost(runId, "events", { attempt, sequence: 1, type: "user", createdAt: Date.now(), payload: { text: instructions } });
    if (completion.error?.code === failureCode) {
      await runnerPost(runId, "events", {
        attempt, sequence: 2, type: "warning", createdAt: Date.now(),
        payload: { code: failureCode, connectionId, connectionName, state: "reauth_required" },
      });
    }
    await runnerPost(runId, "complete", {
      ...completion, attempt, sessionId: null, workspaceId: null,
      usage: { inputTokens: null, outputTokens: null, costMicros: null },
    });
    return { automationId, runId };
  };

  const finished = await completeScheduledRun("Inventory check", { status: "succeeded", resultSummary, error: null });
  const blocked = await completeScheduledRun("Inventory sync", {
    status: "failed", resultSummary: null,
    error: { code: failureCode, message: "The inventory connection needs a fresh sign-in.", retryable: false },
  });
  const { app } = await signedInAppWeb(seed, { den, webPort, workspacePath: seed.tmpPath("inventory-run-cards"), headless: true });
  return { den, app, finished, blocked };
}, { resources: { surfaces: ["appWeb"], services: ["den"] }, timeout: 420_000 });

test("an owner reads a scheduled run's outcome without opening its instructions", async ({ world, user, probe, step, evidence }) => {
  const app = user.on(world.app);
  const page = probe.on(world.app);
  const finishedCard = `[data-automation-run-card="${world.finished.runId}"][data-automation-run-status="done"]`;

  await step("after: the scheduled run opens with Done and a short outcome", async () => {
    await app.click({ role: "button", label: "Automations" });
    await app.click({ role: "button", label: /Inventory check/ });
    await app.click({ role: "button", label: "Open" });
    await app.see({ text: resultSummary }, within);
    await app.see({ text: /^Done$/ }, within);
    await app.see({ role: "button", label: "Show instructions" }, within);
    await app.screenshot();

    const receipt = await probe.api(world.den.admin, `/v1/automation-runs/${world.finished.runId}`);
    expect(receipt.body).toMatchObject({ run: { trigger: "scheduled", status: "succeeded", resultSummary }, revision: { instructions } });
    const cards = (await page.dom(finishedCard)).elements;
    const openDisclosures = (await page.dom(`${finishedCard} button[aria-expanded="true"]`)).elements.length;
    const text = cards[0]?.text ?? "";
    const leakedIds = rawIds.filter((id) => text.includes(id));
    expect(cards).toHaveLength(1);
    expect(cards[0]?.text).toContain(resultSummary);
    expect(openDisclosures).toBe(0);
    expect(text).not.toContain(instructionText);
    expect(leakedIds).toEqual([]);
    evidence.recordAssertionEvidence("The owner sees the outcome, not the saved instructions",
      `Scheduled receipt: Done · ${resultSummary} ${openDisclosures} disclosures open; ${leakedIds.length} raw references visible.`,
      cards.length === 1 && Boolean(cards[0]?.text.includes(resultSummary)) && openDisclosures === 0 && !text.includes(instructionText) && leakedIds.length === 0);
  });

  await step("the owner chooses to read the run instructions", async () => {
    await app.click({ role: "button", label: "Show instructions" });
    await app.see({ role: "button", label: "Hide instructions" }, within);
    await app.see({ text: /Count each item in the inventory\./ }, within);
    await app.screenshot();
    const card = (await page.dom(finishedCard)).elements[0]?.text ?? "";
    expect(card).toContain(instructionText);
    expect(card).toContain(resultSummary);
    evidence.recordAssertionEvidence("Instructions are available on request",
      `The opened card shows “${instructionText}” alongside “${resultSummary}”`, card.includes(instructionText) && card.includes(resultSummary));
  });

  await step("a blocked run offers to reconnect the specific account", async () => {
    await app.click({ role: "button", label: "Back to Automations" });
    await app.click({ role: "button", label: /Inventory sync/ });
    await app.click({ role: "button", label: "Open" });
    await app.see({ text: /^Needs you$/ }, within);
    await app.see({ role: "button", label: reconnectLabel }, within);
    await app.screenshot();

    const receipt = await probe.api(world.den.admin, `/v1/automation-runs/${world.blocked.runId}`);
    expect(receipt.body).toMatchObject({ run: { trigger: "scheduled", status: "failed", error: { code: failureCode } } });
    const cards = (await page.dom(`[data-automation-run-card="${world.blocked.runId}"][data-automation-run-status="needs_you"]`)).elements;
    const text = cards[0]?.text ?? "";
    const leakedIds = rawIds.filter((id) => text.includes(id));
    expect(cards).toHaveLength(1);
    expect(cards[0]?.text).toContain(reconnectLabel);
    expect(leakedIds).toEqual([]);
    evidence.recordAssertionEvidence("The failed run identifies how the owner can unblock it",
      `Needs you · ${reconnectLabel}; ${leakedIds.length} raw references visible.`,
      cards.length === 1 && Boolean(cards[0]?.text.includes(reconnectLabel)) && leakedIds.length === 0);
  });
});
