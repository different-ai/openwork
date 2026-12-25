import { expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { AutomationRunEvent, AutomationRunReceipt } from "@openwork/types/automations";
import { personalAgentDetailSchema, personalAgentRequestSchema, type PersonalAgentRole } from "@openwork/types/den/personal-agents";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";

import { createDenClient } from "../src/app/lib/den";
import { AgentRunEntry } from "../src/react-app/domains/agents/agent-run-result";
import type { AgentsRuntime } from "../src/react-app/domains/agents/agents-runtime";
import { agentListKey, agentRequestsKey, agentsQueryRoot } from "../src/react-app/domains/agents/use-agents";
import { createDefaultPlatform, PlatformProvider } from "../src/react-app/kernel/platform";

const now = Date.parse("2026-01-02T09:00:00Z");
const agentId = "agent_test";
const runId = "run_test";
const routineId = "routine_test";
const revisionId = "revision_test";
const organizationId = "org_test";
const principal = "member_test";
const routineName = "Morning digest";
const instructions = "Check the new notes and summarize the decisions.";
const result = "Summarized three decisions. No deadlines changed. The notes have the details.";
const model = { providerId: "openwork-cloud", modelId: "default" };

function runEvent(sequence: number, type: AutomationRunEvent["type"], payload: AutomationRunEvent["payload"]): AutomationRunEvent {
  return { id: `event-${sequence}`, runId, attempt: 1, sequence, type, payload, createdAt: now };
}

const receipt: AutomationRunReceipt = {
  run: {
    id: runId, automationId: routineId, revisionId, trigger: "scheduled", scheduledFor: now, idempotencyKey: "digest-test",
    status: "succeeded", leaseOwner: null, leaseExpiresAt: null, heartbeatAt: null, attemptCount: 1,
    executionTarget: "cloud", executionThread: null, ...model, modelVariant: null, startedAt: now, finishedAt: now + 1_000,
    error: null, resultSummary: result, usage: { inputTokens: null, outputTokens: null, costMicros: null }, createdAt: now, updatedAt: now + 1_000,
  },
  automation: {
    id: routineId, organizationId, ownerMemberId: principal, name: routineName, state: "active", currentRevisionId: revisionId,
    nextDueAt: null, latestRunAt: now, needsAttentionReason: null, createdAt: now, updatedAt: now, archivedAt: null,
  },
  revision: {
    id: revisionId, automationId: routineId, version: 1, instructions, schedule: { kind: "daily", timezone: "UTC", hour: 9, minute: 0 },
    model, maximumRuntimeMs: 60_000, digest: "fixture-digest-for-tests", createdAt: now,
  },
  events: [runEvent(1, "user", { text: instructions }), runEvent(2, "assistant", { text: result })],
};

async function renderRun(
  options: { receipt?: AutomationRunReceipt; role?: PersonalAgentRole; unavailable?: boolean; approval?: boolean },
  check: (container: HTMLElement, mocks: { getRun: ReturnType<typeof mock<AgentsRuntime["client"]["getPersonalAgentRun"]>> }) => void | Promise<void>,
) {
  const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const denBaseUrl = "https://den.example.test";
  const getRun = mock<AgentsRuntime["client"]["getPersonalAgentRun"]>(async () => {
    if (options.unavailable) throw new Error("Run unavailable");
    if (options.receipt) return options.receipt;
    return new Promise<AutomationRunReceipt>(() => {});
  });
  const request = personalAgentRequestSchema.parse({
    id: "request_test", agentId, kind: "tool", status: "pending", requestedByCaller: true,
    requestedBy: { memberId: principal, name: "Example operator" }, runId, connectionId: "calendar", connectionName: "Calendar",
    toolName: "calendar-write-event", toolTitle: "Create an event", summary: null, change: null,
    decidedBy: null, decidedAt: null, createdAt: new Date(now).toISOString(), canDecide: ["allow_once"],
  });
  const runtime: AgentsRuntime = {
    denBaseUrl, organizationId, principal, workspaceId: "workspace_test", selectedSessionId: "session_test",
    client: { ...createDenClient({ baseUrl: denBaseUrl }), getPersonalAgentRun: getRun, listPersonalAgentRequests: async () => ({ items: options.approval ? [request] : [] }) },
    createSession: async () => null, openSession: () => {}, sessionState: async () => "open", renameSession: () => {},
  };
  const cache = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  if (options.receipt) cache.setQueryData([...agentsQueryRoot(runtime), "run", agentId, runId], options.receipt);
  if (options.approval) {
    const createdAt = new Date(now).toISOString();
    const agent = personalAgentDetailSchema.parse({
      agent: { id: agentId, organizationId, ownerMemberId: principal, name: "Digest helper", state: "active", currentRevisionId: revisionId, createdAt, updatedAt: createdAt, archivedAt: null },
      revision: { id: revisionId, agentId, version: 1, brief: "Summarize the notes", toolPolicy: { tools: {}, connections: {} }, defaultExecutionTarget: "cloud", monthlyBudgetMicros: null, digest: "fixture-digest-for-tests", createdAt },
      routineCount: 0, routines: [], openRequestCount: 1,
    });
    cache.setQueryData(agentListKey(runtime), [agent]);
    cache.setQueryData(agentRequestsKey(runtime, agentId), [request]);
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = (await import("react-dom/client")).createRoot(container);
  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={cache}>
          <PlatformProvider value={createDefaultPlatform()}>
            <AgentRunEntry runtime={runtime} agentId={agentId} role={options.role ?? "owner"} run={options.receipt?.run ?? receipt.run} routineName={routineName} />
          </PlatformProvider>
        </QueryClientProvider>,
      );
    });
    await check(container, { getRun });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    cache.clear();
    if (ownsDom) await GlobalRegistrator.unregister();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  }
}

function button(container: HTMLElement, label: string) {
  return [...container.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === label);
}

async function click(container: HTMLElement, label: string) {
  const control = button(container, label);
  if (!control) throw new Error(`Missing action: ${label}`);
  await act(async () => control.click());
}

test("a routine shows its outcome without replaying instructions as a user message", async () => {
  await renderRun({ receipt }, async (container) => {
    expect(container.textContent).toContain(routineName);
    expect(container.textContent).toContain("Done");
    expect(container.textContent).toContain("Summarized three decisions. No deadlines changed.");
    expect(container.textContent).not.toContain(instructions);
    expect(container.textContent).not.toContain("The notes have the details.");

    await click(container, "Show activity");
    const transcript = container.querySelector("[data-automation-run-transcript]");
    expect(transcript?.textContent).toContain(result);
    expect(transcript?.textContent).not.toContain(instructions);
    expect(container.querySelector('[data-message-role="user"]')).toBeNull();

    await click(container, "Show instructions");
    expect(container.textContent).toContain(instructions);
    expect(container.querySelector('[data-message-role="user"]')).toBeNull();
  });
});

test("the working card keeps live activity behind its disclosure", async () => {
  const progress = "I found three decisions to summarize.";
  await renderRun({ receipt: {
    ...receipt,
    run: { ...receipt.run, status: "running", finishedAt: null, resultSummary: null },
    events: [receipt.events[0], runEvent(2, "assistant", { text: progress })],
  } }, async (container) => {
    expect(container.textContent).toContain("Working");
    expect(container.textContent).not.toContain(progress);
    await click(container, "Show activity");
    expect(container.querySelector("[data-automation-run-transcript]")?.textContent).toContain(progress);
    expect(container.querySelector('[data-message-role="user"]')).toBeNull();
  });
});

test("a failed run shows a short outcome and keeps the full error available without a transcript", async () => {
  const error = "The notes could not be opened. No changes were made. The source is no longer in the shared folder.";
  await renderRun({ receipt: {
    ...receipt,
    run: { ...receipt.run, status: "failed", resultSummary: null, error: { code: "execution_failed", message: error, retryable: false } },
    events: [receipt.events[0]],
  } }, async (container) => {
    expect(container.textContent).toContain("Failed");
    expect(container.textContent).toContain("The notes could not be opened. No changes were made.");
    expect(container.textContent).not.toContain("The source is no longer in the shared folder.");
    await click(container, "Show activity");
    expect(container.textContent).toContain(error);
  });
});

test("a teammate sees the scheduled run summary without fetching the receipt", async () => {
  await renderRun({ role: "collaborator" }, (container, { getRun }) => {
    expect(container.textContent).toContain(routineName);
    expect(container.textContent).toContain("Summarized three decisions.");
    expect(container.textContent).not.toContain(instructions);
    expect(button(container, "Show instructions")).toBeUndefined();
    expect(button(container, "Show activity")).toBeUndefined();
    expect(getRun).not.toHaveBeenCalled();
  });
});

test("shows the existing loading line while the receipt is pending", async () => {
  await renderRun({}, (container) => {
    expect(container.textContent).toContain("Working on Morning digest");
  });
});

test("shows the existing unavailable line when the receipt cannot be loaded", async () => {
  await renderRun({ unavailable: true }, async (container) => {
    await act(async () => { await Bun.sleep(30); });
    expect(container.textContent).toContain("The result of Morning digest could not be loaded.");
  });
});

test("offers to review an approval only when its composer card is present and moves focus to it", async () => {
  await renderRun({ approval: true, receipt: {
    ...receipt,
    events: [receipt.events[0], runEvent(2, "capability_execution", {
      connectionId: "calendar", connectionName: "Calendar", tool: "calendar-write-event", outcome: "asked",
    })],
  } }, async (container) => {
    expect(container.textContent).toContain("Partly done");
    expect(button(container, "Review approval")).toBeUndefined();
    const dock = document.createElement("div");
    dock.setAttribute("data-agent-chat-dock", "");
    const interaction = document.createElement("div");
    interaction.setAttribute("data-composer-interaction", "permission");
    const approval = document.createElement("div");
    approval.setAttribute("data-agent-ask", "request_test");
    interaction.append(approval);
    dock.append(interaction);
    try {
      await act(async () => { document.body.append(dock); });
      await click(container, "Review approval");
      expect(document.activeElement).toBe(approval);
    } finally {
      await act(async () => dock.remove());
    }
    expect(button(container, "Review approval")).toBeUndefined();
  });
});
