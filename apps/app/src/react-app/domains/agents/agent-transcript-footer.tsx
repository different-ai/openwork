import { t } from "@/i18n";
import { cn } from "@/lib/utils";

import { AgentChangeRequest } from "./agent-change-request";
import { AgentToolReceipt, canDecideAgentToolRequest, isVisibleAgentRequest } from "./agent-tool-request";
import { AgentToolReceipts } from "./agent-tool-receipts";
import { groupToolReceipts, toolReceipt } from "./agent-tool-receipts-model";
import { agentChatFor, agentChatKey, isStandingChat, useAgentChatStore } from "./agent-chat-store";
import { AGENT_ROW_INSET } from "./agent-run-result";
import { AgentRunStack } from "./agent-run-stack";
import { AGENT_CHAT_RUN_GROUP_LIMIT, agentRunGroups } from "./agent-thread-messages";
import { useAgentsRuntime } from "./agents-runtime";
import { isActiveRun, useAgentDetail, useAgentRequestsQuery, useAgentRunsQuery } from "./use-agents";

export function AgentTranscriptFooter(props: { sessionId: string }) {
  const runtime = useAgentsRuntime();
  const chat = useAgentChatStore((state) => agentChatFor(state.chats, runtime, props.sessionId));
  const agent = useAgentDetail(runtime, chat?.agentId);
  const agentId = chat && isStandingChat(chat) && agent ? agent.agent.id : null;
  const active = agent?.routines.some((routine) => isActiveRun(routine.latestRun)) ?? false;
  const runsQuery = useAgentRunsQuery(runtime, agentId, active);
  const requestsQuery = useAgentRequestsQuery(runtime, agentId, Boolean(agent?.openRequestCount));
  if (!runtime || !chat || !agent || !agentId) return null;
  const visibleRuns = agentRunGroups((runsQuery.data ?? []).filter((run) => run.id !== chat.firstRunId), AGENT_CHAT_RUN_GROUP_LIMIT);
  const requests = (requestsQuery.data ?? []).filter((request) => !canDecideAgentToolRequest(request) && isVisibleAgentRequest(agent, request))
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  if (!visibleRuns.length && !requests.length && !runsQuery.isError && !requestsQuery.isError) return null;

  return (
    <div data-agent-runs className="flex w-full flex-col gap-5 pb-4">
      {visibleRuns.map(({ key, run, earlier }) => <AgentRunStack key={key} runtime={runtime} agentId={agentId} role={agent.role} latest={run} earlier={earlier}
        nameOf={(automationId) => agent.routines.find((routine) => routine.id === automationId)?.name ?? agent.agent.name} />)}
      {runsQuery.isError && <p className={cn(AGENT_ROW_INSET, "text-xs text-dls-secondary")}>{t("agents.runs_unavailable")}</p>}
      {groupToolReceipts(requests, (request) => toolReceipt(agent, request), (request) => agentChatKey(runtime, request.id)).map((row) => row.kind === "receipts"
        ? <div key={row.key} className={AGENT_ROW_INSET}><AgentToolReceipts agent={agent} receipts={row.receipts} /></div>
        : <div key={agentChatKey(runtime, row.item.id)} className={AGENT_ROW_INSET}>
          {row.item.kind === "tool" ? <AgentToolReceipt agent={agent} request={row.item} />
            : <AgentChangeRequest runtime={runtime} agent={agent} request={row.item} />}
        </div>)}
      {requestsQuery.isError && <p className={cn(AGENT_ROW_INSET, "text-xs text-dls-secondary")}>{t("agents.requests_unavailable")}</p>}
    </div>
  );
}
