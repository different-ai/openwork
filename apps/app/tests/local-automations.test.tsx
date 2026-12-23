import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { preferAutomationModel, type AutomationModelOption } from "../src/react-app/domains/automations/automation-model-options";
import { createLocalAutomationsClient } from "../src/react-app/domains/automations/local-automations-client";

GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { CloudSignInEmptyState } = await import("../src/react-app/domains/cloud/cloud-sign-in-banner");
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  await GlobalRegistrator.unregister();
});

const automation = {
  id: "automation_1", organizationId: "local", ownerMemberId: "local", name: "Morning report", state: "active",
  currentRevisionId: "rev_1", nextDueAt: 2, latestRunAt: null, needsAttentionReason: null, createdAt: 1, updatedAt: 1, archivedAt: null,
};
const revision = {
  id: "rev_1", automationId: "automation_1", version: 1, instructions: "Summarize.",
  schedule: { kind: "daily", timezone: "UTC", hour: 9, minute: 0 }, model: { providerId: "local", modelId: "fast" },
  executionTarget: "desktop", workspaceId: "ws_1", maximumRuntimeMs: 900_000, digest: "0123456789abcdef", createdAt: 1,
};
const detail = { automation, revision, latestRun: null };

test("the automations page talks to this computer with the same operations it uses for an account", async () => {
  const calls: string[] = [];
  const client = createLocalAutomationsClient({
    requestLocalAutomations: async (path, options) => {
      calls.push(`${options?.method ?? "GET"} ${path}`);
      if (path === "/local-automations" && !options) return { items: [detail], nextCursor: null };
      if (path.endsWith("/runs")) return { items: [], nextCursor: null };
      return detail;
    },
  });
  expect((await client.listAutomations("local")).items[0]?.automation.name).toBe("Morning report");
  expect((await client.getAutomation("local", "a/1")).revision.workspaceId).toBe("ws_1");
  await client.updateAutomation("local", "a1", { name: "Other" });
  await client.activateAutomation("local", "a1");
  await client.deactivateAutomation("local", "a1");
  await client.archiveAutomation("local", "a1");
  expect((await client.listAutomationRuns("local", "a1")).items).toEqual([]);
  expect(calls).toEqual([
    "GET /local-automations", "GET /local-automations/a%2F1", "PATCH /local-automations/a1", "POST /local-automations/a1/activate",
    "POST /local-automations/a1/deactivate", "DELETE /local-automations/a1", "GET /local-automations/a1/runs",
  ]);
});

test("a server answer that is not an automation is refused", async () => {
  const client = createLocalAutomationsClient({ requestLocalAutomations: async () => ({ items: [{}] }) });
  await expect(client.listAutomations("local")).rejects.toThrow();
});

test("a new automation starts with the model people already chat with", () => {
  const option = (providerId: string, modelId: string): AutomationModelOption => ({
    providerId, modelId, providerName: providerId, modelName: modelId, logoProviderId: providerId, accessKind: "desktop_runtime",
  });
  const options = [option("a", "paid"), option("b", "mine"), option("c", "other")];
  expect(preferAutomationModel(options, { providerID: "b", modelID: "mine" }).map((model) => model.modelId)).toEqual(["mine", "paid", "other"]);
  expect(preferAutomationModel(options, { providerID: "x", modelID: "gone" })).toEqual(options);
  expect(preferAutomationModel(options, null)).toEqual(options);
});

test("the signed-out screen keeps sign-in first and offers the extra choice below it", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let chosen = 0;
  try {
    await act(async () => root.render(
      <CloudSignInEmptyState icon={null} title="Automations" onSignIn={() => undefined}>
        <button type="button" onClick={() => { chosen++; }}>Use without an account</button>
      </CloudSignInEmptyState>,
    ));
    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.map((button) => button.textContent)).toEqual(["Sign in to OpenWork Cloud", "Use without an account"]);
    await act(async () => buttons[1]?.click());
    expect(chosen).toBe(1);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
