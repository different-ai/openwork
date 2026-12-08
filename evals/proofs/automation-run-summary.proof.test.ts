import type { Seed } from "@openwork/env";
import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { isRecord } from "../worlds/library.ts";

const name = "Inventory check";
const resultSummary = "Counted 12 items.";

const test = spec.world(async (seed: Seed) => {
  const den = await seed.den({
    web: true,
    org: { name: "Automation receipt workspace", admin: { name: "Workspace owner" } },
    env: { DEN_AUTOMATIONS_ENABLED: "true", DEN_AUTOMATIONS_RUNTIME_ENABLED: "true" },
  });
  const post = async (path: string, body: unknown, status: number, label: string) => {
    const reply = await seed.api(den.admin, path, { method: "POST", body: JSON.stringify(body) });
    if (reply.response.status !== status || !isRecord(reply.body)) throw new Error(`${label}: HTTP ${reply.response.status}`);
    return reply.body;
  };
  // Only the desktop runner in this world can do work. Den can validate this
  // model from its definition without calling a provider.
  const modelId = "inventory-fixture";
  const { llmProvider } = await post("/v1/llm-providers", {
    name: "Fixture model", source: "custom", allMembers: true, memberIds: [], teamIds: [], apiKey: "synthetic-automation-key",
    customConfig: {
      id: "receipt-fixture", name: "Fixture model", npm: "@ai-sdk/openai-compatible",
      options: { baseURL: "http://127.0.0.1:9/v1" }, env: ["AUTOMATION_FIXTURE_API_KEY"],
      models: [{ id: modelId, name: "Fixture model", tool_call: true }],
    },
  }, 201, "Register fixture model");
  if (!isRecord(llmProvider) || typeof llmProvider.id !== "string") throw new Error("Fixture model missing");

  const { automation } = await post("/v1/automations", {
    name, instructions: "Count the items in the inventory.",
    schedule: { kind: "once", at: Date.now() + 86_400_000, timezone: "UTC" },
    model: { providerId: llmProvider.id, modelId },
  }, 201, "Create Automation");
  if (!isRecord(automation) || typeof automation.id !== "string") throw new Error("Automation missing");
  const issueRun = async () => {
    const { run } = await post(`/v1/automations/${automation.id}/run`, {}, 202, "Run Automation");
    if (!isRecord(run) || typeof run.id !== "string") throw new Error("Run missing");
    return run.id;
  };

  const { token } = await post("/v1/automation-runners/token", {
    runnerId: "receipt-fixture-desktop", protocolVersion: 1, supportedExecutionTargets: ["desktop"],
    appVersion: "1.0.0", platform: "linux", concurrency: 1, capabilities: [],
  }, 200, "Register fixture desktop");
  if (typeof token !== "string") throw new Error("Runner registration is missing a token");
  const finishedRunId = await issueRun();
  const runnerPost = async (action: "claim" | "complete", body?: unknown) => {
    const response = await fetch(`${den.ref.apiUrl}/v1/automation-runs/${finishedRunId}/${action}`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error(`Runner ${action}: HTTP ${response.status}`);
    const payload: unknown = await response.json();
    return payload;
  };
  const claim = await runnerPost("claim");
  if (!isRecord(claim) || !isRecord(claim.assignment) || typeof claim.assignment.attempt !== "number") throw new Error("Run was not assigned");
  await runnerPost("complete", {
    attempt: claim.assignment.attempt, status: "succeeded", sessionId: null, workspaceId: null, resultSummary,
    usage: { inputTokens: null, outputTokens: null, costMicros: null }, error: null,
  });
  const waitingRunId = await issueRun();
  const web = await seed.web({ den, signedInAs: den.admin, startPath: "/dashboard/automations", headless: true, viewport: { width: 1280, height: 900 } });
  return { den, web, finishedRunId, waitingRunId };
}, { resources: { surfaces: ["web"], services: ["den"] }, timeout: 300_000 });

test("an owner sees the written result when opening a run in Den", async ({ world, user, probe, step, evidence }) => {
  await step("the owner opens the Automation's run history", async () => {
    await user.click({ role: "button", label: /Inventory check/ });
    await user.see({ role: "heading", label: "Run history" });
    await user.see({ role: "button", label: /Succeeded/ });
    evidence.recordAssertionEvidence("The run appears in history", "The Automation has a succeeded run that can be opened.", (await probe.text()).includes("Succeeded"));
  });

  await step("after: the succeeded run shows its written result instead of null", async () => {
    await user.click({ role: "button", label: /Succeeded/ });
    const receipt = await probe.api(world.den.admin, `/v1/automation-runs/${world.finishedRunId}`);
    expect(receipt.body).toMatchObject({ run: { validatedResult: null, resultSummary } });
    await user.see({ text: /^Usage:/ });
    await user.screenshot();
    const page = await probe.text();
    evidence.recordAssertionEvidence("The written result is visible", "The receipt has no structured result, so it should show Counted 12 items.", page.includes(resultSummary) && !/^null$/m.test(page));
    await user.see({ text: resultSummary });
    await user.notSee({ text: /^null$/ });
  });

  await step("a waiting run tells the owner there is no result yet", async () => {
    await user.click({ role: "button", label: /Queued/ });
    const receipt = await probe.api(world.den.admin, `/v1/automation-runs/${world.waitingRunId}`);
    expect(receipt.body).toMatchObject({ run: { validatedResult: null, resultSummary: null } });
    await user.see({ text: "This run has no result yet." });
    await user.notSee({ text: resultSummary });
    await user.notSee({ text: /^null$/ });
    const page = await probe.text();
    evidence.recordAssertionEvidence("No result is mistaken for a summary", "The waiting receipt shows This run has no result yet.", page.includes("This run has no result yet.") && !/^null$/m.test(page));
    await user.screenshot();
  });
});
