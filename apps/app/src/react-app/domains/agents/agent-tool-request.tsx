import type { PersonalAgentDetail, PersonalAgentRequest } from "@openwork/types/den/personal-agents";

import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { t } from "@/i18n";
import { ToolApprovalCard } from "@/react-app/design-system/tool-approval-card";

import { requestConnectionName, requestToolTitle, shouldRerunAfterToolDecision, toolRequestWaitingLine } from "./agent-permission-words";
import { AgentToolReceipts } from "./agent-tool-receipts";
import { toolReceipt } from "./agent-tool-receipts-model";
import type { AgentsRuntime } from "./agents-runtime";
import { AgentConnectionLogo } from "./agent-connection-logo";
import { useAgentToolsQuery, useDecideAgentToolRequest } from "./use-agent-permissions";

export function isVisibleAgentRequest(agent: PersonalAgentDetail, request: PersonalAgentRequest): boolean {
  if (request.kind !== "tool" || request.status !== "pending" || !request.connectionId) return true;
  if (!request.toolName) return !(request.connectorAccess && agent.revision.toolPolicy.connections[request.connectionId] === "allow");
  return agent.revision.toolPolicy.tools[request.connectionId]?.[request.toolName] !== "block";
}

export function canDecideAgentToolRequest(request: PersonalAgentRequest): boolean {
  return request.kind === "tool" && (request.status === "pending" || request.status === "awaiting_owner")
    && request.canDecide.some((choice) => choice !== "approve");
}

export function AgentToolDecision({ runtime, agent, request, onAllowed, onDecided, onChooseTools }: {
  runtime: AgentsRuntime;
  agent: PersonalAgentDetail;
  request: PersonalAgentRequest;
  onAllowed?: () => void;
  onDecided?: (allowed: boolean) => void;
  onChooseTools?: () => void;
}) {
  const decision = useDecideAgentToolRequest(runtime, agent.agent.id, request.id, (updated, choice) => {
    const allowed = choice === "turn_on"
      ? updated.status === "always_allowed" && updated.requestedByCaller
      : shouldRerunAfterToolDecision(updated, choice);
    onDecided?.(allowed);
    if (allowed) onAllowed?.();
  });
  const name = agent.agent.name;
  const connectorAccess = request.connectorAccess === true;
  const tool = requestToolTitle(request);
  const connection = requestConnectionName(request);
  const catalog = useAgentToolsQuery(runtime, agent.agent.id);
  const known = request.toolName ? catalog.data?.connections.find((entry) => entry.connectionId === request.connectionId)?.tools.find((entry) => entry.name === request.toolName) : undefined;
  const computer = request.connectionId === "computer";
  const skills = request.connectionId === "skills";

  return (
    <PublicPart path="agents.chat.approval" value={{ busy: decision.isPending }}>
      <ToolApprovalCard data-agent-ask={request.id}
        variant="composer"
        icon={<AgentConnectionLogo connectionId={request.connectionId} name={connection} size="md" />}
        eyebrow={t("agents.ask_eyebrow", { agent: name })}
        title={request.toolName ? tool : computer ? connection : t("agents.ask_whole_connection", { connection })}
        tag={skills && request.toolName ? t("agents.permissions_skill_tag") : known ? t(known.write ? "agents.permissions_changes" : "agents.permissions_reads") : undefined}
        line={connectorAccess && computer ? t("agents.computer_ask_line")
          : connectorAccess && skills && request.toolName ? t("agents.permissions_skill_ask_line")
          : connectorAccess ? t(request.toolName ? "agents.connector_ask_tool_line" : "agents.connector_ask_line", { connection })
          : t("agents.permission_ask_in_connection", { connection })}
        details={onChooseTools && (request.toolName || !connectorAccess || agent.role !== "owner") ? { label: t("agents.ask_view_permissions"), run: onChooseTools } : undefined}
        decisions={request.canDecide.filter((choice) => choice !== "approve" && choice !== "turn_on")}
        turnOn={connectorAccess && request.canDecide.includes("turn_on") ? {
          label: agent.role === "manager" ? t("agents.connector_ask_request_on", { connection })
            : computer ? t("agents.computer_ask_turn_on") : t("agents.connector_ask_turn_on", { connection }),
          run: () => decision.mutate("turn_on"),
          primary: computer,
        } : undefined}
        chooseTools={connectorAccess && !computer && !request.toolName && agent.role === "owner" && onChooseTools
          ? { label: t("agents.connector_ask_choose_tools"), run: onChooseTools } : undefined}
        busy={decision.isPending} onDecide={(choice) => decision.mutate(choice)}>
        {decision.isError && <p role="alert" className="mt-2 text-xs text-dls-secondary">{t("agents.connector_ask_decision_failed")}</p>}
        {!connectorAccess && agent.role === "owner" && !request.canDecide.includes("always_allow") && (
          <p className="mt-2 text-xs text-dls-secondary">{t("agents.permission_ask_admin")}</p>
        )}
      </ToolApprovalCard>
    </PublicPart>
  );
}

export function AgentToolReceipt({ agent, request, answered = false }: { agent: PersonalAgentDetail; request: PersonalAgentRequest; answered?: boolean }) {
  if (request.status === "awaiting_owner") {
    return <p data-agent-ask={request.id} role="status" className="text-xs leading-relaxed text-dls-secondary">{t("agents.connector_ask_waiting", { connection: requestConnectionName(request) })}</p>;
  }
  if (request.status === "pending") {
    const waiting = toolRequestWaitingLine(request, agent.owner);
    return waiting ? <p data-agent-ask={request.id} className="text-xs leading-relaxed text-dls-secondary">{waiting}</p> : null;
  }
  const receipt = toolReceipt(agent, request);
  return receipt ? <AgentToolReceipts agent={agent} receipts={[receipt]} answered={answered} /> : null;
}
