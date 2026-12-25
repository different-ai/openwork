import { expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { AutomationRun, AutomationRunReceipt } from "@openwork/types/automations";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";

import { createDenClient } from "../src/app/lib/den";
import { AgentRunStack } from "../src/react-app/domains/agents/agent-run-stack";
import type { AgentsRuntime } from "../src/react-app/domains/agents/agents-runtime";
import { createDefaultPlatform, PlatformProvider } from "../src/react-app/kernel/platform";

const denBaseUrl = "https://den.example.test";
const organizationId = "org-example";
const agentId = "agent-example";
const automationId = "routine-notes";
const revisionId = "revision-notes";
const routineName = "Summarize notes";
const model = { providerId: "test-provider", modelId: "test-model" };

function runAt(id: string, hour: number, resultSummary: string): AutomationRun {
  const at = new Date(2026, 10, 26, hour).getTime();
  return {
    id, automationId, revisionId, trigger: "scheduled", scheduledFor: at, idempotencyKey: id,
    status: "succeeded", leaseOwner: null, leaseExpiresAt: null, heartbeatAt: null, attemptCount: 1,
    executionTarget: "cloud", executionThread: null, ...model, modelVariant: null,
    startedAt: at, finishedAt: at + 2_000, error: null, resultSummary,
    usage: { inputTokens: null, outputTokens: null, costMicros: null }, createdAt: at, updatedAt: at + 2_000,
  };
}

async function waitForText(container: HTMLElement, text: string) {
  for (let attempt = 0; attempt < 30 && !container.textContent?.includes(text); attempt++) {
    await act(async () => { await Bun.sleep(5); });
  }
  expect(container.textContent).toContain(text);
}

test("the latest result is visible and earlier receipts load only after opening the stack", async () => {
  const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  const previousActEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

  const morning = runAt("morning", 9, "Found one note.");
  const midday = runAt("midday", 12, "Found two notes.");
  const latest = runAt("afternoon", 15, "Found three notes.");
  const getPersonalAgentRun = mock(async (_orgId: string, _agentId: string, runId: string): Promise<AutomationRunReceipt> => {
    const run = [morning, midday, latest].find((item) => item.id === runId);
    if (!run) throw new Error("Unknown run");
    return {
      run,
      automation: {
        id: automationId, organizationId, ownerMemberId: "member-example", name: routineName, state: "active",
        currentRevisionId: revisionId, nextDueAt: null, latestRunAt: latest.createdAt, needsAttentionReason: null,
        createdAt: morning.createdAt, updatedAt: latest.createdAt, archivedAt: null,
      },
      revision: {
        id: revisionId, automationId, version: 1, instructions: "Summarize new notes.",
        schedule: { kind: "daily", hour: 9, minute: 0, timezone: "UTC" }, model,
        maximumRuntimeMs: 60_000, digest: "notes-revision-digest", createdAt: morning.createdAt,
      },
      events: [],
    };
  });
  const runtime: AgentsRuntime = {
    denBaseUrl, organizationId, principal: "member-example", workspaceId: "workspace-example", selectedSessionId: null,
    client: { ...createDenClient({ baseUrl: denBaseUrl }), getPersonalAgentRun },
    createSession: async () => null, openSession: () => {}, sessionState: async () => "open", renameSession: () => {},
  };
  const cache = new QueryClient();
  const container = document.createElement("div");
  document.body.append(container);
  const root = (await import("react-dom/client")).createRoot(container);

  try {
    await act(async () => root.render(
      <QueryClientProvider client={cache}>
        <PlatformProvider value={createDefaultPlatform()}>
          <AgentRunStack runtime={runtime} agentId={agentId} role="owner" latest={latest} earlier={[midday, morning]} nameOf={() => routineName} />
        </PlatformProvider>
      </QueryClientProvider>,
    ));
    await waitForText(container, "Found three notes.");
    expect(getPersonalAgentRun.mock.calls).toEqual([[organizationId, agentId, latest.id]]);
    expect(container.textContent).not.toContain("Found two notes.");
    expect(container.textContent).not.toContain("Found one note.");

    const disclosure = [...container.querySelectorAll("button")].find((button) => button.textContent?.trim() === "2 earlier runs that day");
    if (!disclosure) throw new Error("Expected the earlier-runs disclosure");
    await act(async () => disclosure.click());
    await waitForText(container, "Found two notes.");
    await waitForText(container, "Found one note.");
    expect(getPersonalAgentRun.mock.calls.map(([, , id]) => id)).toEqual([latest.id, midday.id, morning.id]);
    const text = container.textContent ?? "";
    expect(text.indexOf("Found two notes.")).toBeLessThan(text.indexOf("Found one note."));
  } finally {
    await act(async () => root.unmount());
    cache.clear();
    container.remove();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousActEnvironment);
    if (ownsDom) await GlobalRegistrator.unregister();
  }
});
