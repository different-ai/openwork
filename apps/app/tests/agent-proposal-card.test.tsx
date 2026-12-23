import { expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { PersonalAgentProposal } from "@openwork/types/den/personal-agents";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DynamicToolUIPart } from "ai";
import { act } from "react";

import { createDenClient } from "../src/app/lib/den";
import { AgentProposalCard } from "../src/react-app/domains/agents/agent-proposal-card";
import { PersonalAgentsProvider, type AgentsRuntime } from "../src/react-app/domains/agents/agents-runtime";

const proposal: PersonalAgentProposal = {
  name: "Inbox summary",
  brief: "Summarize my inbox.",
  routine: {
    name: "Morning summary",
    instructions: "Summarize unread messages.",
    schedule: { kind: "daily", timezone: "UTC", hour: 9, minute: 0 },
  },
};

const part: DynamicToolUIPart = {
  type: "dynamic-tool",
  toolName: "openwork_execute",
  toolCallId: "inbox-summary-proposal",
  state: "output-available",
  input: {},
  output: { ok: true, id: "agent.propose", result: { kind: "agent-proposal", created: false, proposal } },
};

test("Something else is an inline textbox that submits a revision without starting the agent", async () => {
  const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

  const denBaseUrl = "https://den.example.test";
  const createPersonalAgent = mock(async () => { throw new Error("A revision must not create an agent"); });
  const runtime: AgentsRuntime = {
    denBaseUrl,
    organizationId: "org_proposal_test",
    principal: "member_proposal_test",
    workspaceId: "ws_proposal_test",
    selectedSessionId: "session_proposal_test",
    client: { ...createDenClient({ baseUrl: denBaseUrl }), createPersonalAgent },
    createSession: async () => null,
    openSession: () => {},
    sessionState: async () => "open",
    renameSession: () => {},
  };
  const cache = new QueryClient();
  const setPrompt = mock((_text: string) => {});
  const submitPrompt = mock(async (_text: string): Promise<boolean> => true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = (await import("react-dom/client")).createRoot(container);

  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={cache}>
          <PersonalAgentsProvider value={runtime}>
            <AgentProposalCard sessionId="session_proposal_test" workspaceId={runtime.workspaceId} part={part} latest readOnly={false} setPrompt={setPrompt} submitPrompt={submitPrompt} />
          </PersonalAgentsProvider>
        </QueryClientProvider>,
      );
    });

    const card = container.querySelector(`[data-agent-proposal="${part.toolCallId}"]`)!;
    const textbox = [...card.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input:not([type]), input[type="text"], textarea')]
      .find((field) => field.getAttribute("aria-label") === "Something else"
        || [...(field.labels ?? [])].some((label) => label.textContent?.trim() === "Something else")
        || field.placeholder === "Something else");
    expect(textbox).toBeDefined();
    if (!textbox) throw new Error("Missing inline Something else textbox");
    expect([...card.querySelectorAll("button")].some((button) => button.textContent?.includes("Something else"))).toBe(false);

    const revision = "Only include messages that need a reply.";
    const prototype = textbox instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    await act(async () => {
      Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(textbox, revision);
      textbox.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(submitPrompt).not.toHaveBeenCalled();

    const submit = card.querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(submit).not.toBeNull();
    await act(async () => { submit!.click(); });

    expect(submitPrompt.mock.calls).toEqual([[revision]]);
    expect(setPrompt).not.toHaveBeenCalled();
    expect(createPersonalAgent).not.toHaveBeenCalled();
    expect(cache.getMutationCache().getAll()).toHaveLength(0);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    cache.clear();
    if (ownsDom) await GlobalRegistrator.unregister();
  }
});
