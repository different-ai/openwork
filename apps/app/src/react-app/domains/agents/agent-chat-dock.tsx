import type { PersonalAgentDetail, PersonalAgentRequest } from "@openwork/types/den/personal-agents";
import { useContext, useRef, type ReactNode } from "react";

import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { t } from "@/i18n";
import { TextComposerSlot, type ComposerQuestion, type TextComposerConversationMentions, type TextComposerProps } from "@/react-app/kernel/text-composer-slot";

import { agentChatFor, agentChatKey, isStandingChat, useAgentChatStore } from "./agent-chat-store";
import { AgentToolDecision, canDecideAgentToolRequest, isVisibleAgentRequest } from "./agent-tool-request";
import { useAgentsRuntime } from "./agents-runtime";
import { useAgentToolsQuery } from "./use-agent-permissions";
import { agentRunQueueMessage, isActiveRun, useAgentActions, useAgentDetail, useAgentRequestsQuery, useAgentRunsQuery } from "./use-agents";

export type AgentChatDockProps = {
  images?: TextComposerProps["images"];
  sessionId: string;
  name: string;
  draft: string;
  focusRequest?: number;
  onDraftChange: (draft: string) => void;
  onSend: () => void | Promise<void>;
  disabled: boolean;
  sending: boolean;
  question?: ComposerQuestion;
  notice?: ReactNode;
  onStop?: () => void | Promise<void>;
  onApprovalAllowed?: (requestId: string) => void;
  conversationMentions?: TextComposerConversationMentions;
};

const MESSAGE_LIMIT = 16_000;

export function AgentChatDock({ images, sessionId, name, draft, focusRequest, onDraftChange, onSend, disabled, sending, question, notice, onStop, onApprovalAllowed, conversationMentions }: AgentChatDockProps) {
  const TextComposer = useContext(TextComposerSlot);
  const runtime = useAgentsRuntime();
  const chat = useAgentChatStore((state) => agentChatFor(state.chats, runtime, sessionId));
  const catalog = useAgentToolsQuery(runtime, chat?.agentId ?? "", Boolean(runtime && chat?.agentId));
  const tooLong = draft.trim().length > MESSAGE_LIMIT;
  return (
    <div data-agent-chat-dock className="mx-auto w-full max-w-[800px] shrink-0 px-4 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-1 max-lg:px-3 lg:px-8">
      {notice}
      {TextComposer && <PublicPart path="agents.chat.composer" value={{ label: t(sending ? "agents.chat_sending" : "agents.chat_send"), disabled: disabled || tooLong, sending }}>
        {({ label, disabled }) => (
          <TextComposer
            images={images}
            scope={runtime ? agentChatKey(runtime, sessionId) : sessionId}
            tools={runtime && chat?.agentId ? {
              loading: catalog.isPending,
              skills: catalog.data?.skills ?? [],
              connections: catalog.data?.connections ?? [],
              onManage: (section) => useAgentChatStore.getState().setPanel(agentChatKey(chat, sessionId), "settings", section),
            } : undefined}
            label={t("agents.placeholder_message", { name })}
            draft={draft}
            focusRequest={focusRequest}
            onDraftChange={onDraftChange}
            onSend={onSend}
            disabled={disabled}
            sending={sending}
            question={question}
            sendLabel={label}
            onStop={onStop}
            status={tooLong ? t("agents.chat_message_too_long") : undefined}
            topAccessory={<AgentDockApproval sessionId={sessionId} onApprovalAllowed={onApprovalAllowed} />}
            conversationMentions={conversationMentions}
          />
        )}
      </PublicPart>}
    </div>
  );
}

export function isBeingChosen(agent: PersonalAgentDetail, request: PersonalAgentRequest, choosing: boolean): boolean {
  if (request.connectorAccess !== true || request.toolName || !request.connectionId) return false;
  return choosing || Object.keys(agent.revision.toolPolicy.tools[request.connectionId] ?? {}).length > 0;
}

function AgentDockApproval({ sessionId, onApprovalAllowed }: { sessionId: string; onApprovalAllowed?: (requestId: string) => void }) {
  const runtime = useAgentsRuntime();
  const chat = useAgentChatStore((state) => agentChatFor(state.chats, runtime, sessionId));
  const agent = useAgentDetail(runtime, chat?.agentId);
  const agentId = chat && isStandingChat(chat) && agent ? agent.agent.id : null;
  const active = agent?.routines.some((routine) => isActiveRun(routine.latestRun)) ?? false;
  const requests = useAgentRequestsQuery(runtime, agentId, Boolean(agent?.openRequestCount));
  const runs = useAgentRunsQuery(runtime, agentId, active);
  const actions = useAgentActions(runtime);
  const panel = useAgentChatStore((state) => state.panel);
  const allowedInBatch = useRef<{ chatRequestId: string | null; runId: string | null }>({ chatRequestId: null, runId: null });
  if (!runtime || !chat || !agent || !agentId) return null;
  const choosing = panel?.view === "settings" && panel.chatKey === agentChatKey(chat, chat.sessionId);
  const request = (requests.data ?? []).filter((entry) => canDecideAgentToolRequest(entry) && isVisibleAgentRequest(agent, entry) && !isBeingChosen(agent, entry, choosing))
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))[0];
  const runQueueMessage = agentRunQueueMessage(actions.runNow.error);
  return <>
    {request && <div data-composer-interaction="permission" className="px-4">
      <AgentToolDecision key={agentChatKey(runtime, request.id)} runtime={runtime} agent={agent} request={request}
        onChooseTools={() => useAgentChatStore.getState().setPanel(agentChatKey(chat, chat.sessionId), "settings", request.connectionId === "skills" ? "skills" : "connectors")}
        onDecided={(allowed) => {
          if (!request.requestedByCaller) return;
          if (!request.runId) {
            if (allowed) allowedInBatch.current.chatRequestId = request.id;
            const morePending = (requests.data ?? []).some((entry) =>
              entry.id !== request.id && !entry.runId && entry.requestedByCaller && canDecideAgentToolRequest(entry) && isVisibleAgentRequest(agent, entry) && !isBeingChosen(agent, entry, choosing));
            const toContinue = allowedInBatch.current.chatRequestId;
            if (!morePending && toContinue) {
              allowedInBatch.current.chatRequestId = null;
              onApprovalAllowed?.(toContinue);
            }
            return;
          }
          if (allowed) allowedInBatch.current.runId = request.runId;
          const morePending = (requests.data ?? []).some((entry) =>
            entry.id !== request.id && entry.runId === request.runId && entry.requestedByCaller && canDecideAgentToolRequest(entry) && isVisibleAgentRequest(agent, entry) && !isBeingChosen(agent, entry, choosing));
          const runIdToRerun = allowedInBatch.current.runId;
          if (!morePending && runIdToRerun) {
            allowedInBatch.current.runId = null;
            const previousRun = runs.data?.find((run) => run.id === runIdToRerun);
            const firstRoutine = agent.routines.find((routine) => routine.state !== "archived");
            const routineId = previousRun?.automationId ?? (runIdToRerun === chat.firstRunId ? chat.routineId : null) ?? firstRoutine?.id;
            actions.runNow.mutate({ agentId, routineId });
          }
        }} />
    </div>}
    {runQueueMessage && <p role="status" className="px-4 pt-2 text-xs text-dls-secondary">{runQueueMessage}</p>}
  </>;
}
