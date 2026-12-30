import { automationRunCardModel, type AutomationRunCardRun, type AutomationRunIssue } from "@openwork/types/automation-run-card";
import type { AutomationRun } from "@openwork/types/automations";
import type { PersonalAgentRole } from "@openwork/types/den/personal-agents";
import { useSyncExternalStore } from "react";

import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { AutomationRunCard, type AutomationRunIssueAction } from "@/react-app/design-system/automation-run-card";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { AutomationRunTranscript } from "@/react-app/design-system/automation-run-transcript";
import { automationRunMessages, runMarkdownText } from "@/react-app/kernel/automation-run-messages";
import { usePlatform } from "@/react-app/kernel/platform";

import { agentRunIssueFix } from "./agent-run-issue-action";
import type { AgentsRuntime } from "./agents-runtime";
import { agentRunSource, isActiveRun, useAgentDetail, useAgentRequestsQuery, useAgentRunQuery } from "./use-agents";

export const AGENT_ROW_INSET = "mx-auto w-full max-w-3xl px-2 md:px-10";

function dockApproval() {
  return document.querySelector<HTMLElement>("[data-agent-chat-dock] [data-composer-interaction='permission'] [data-agent-ask]");
}

function dockApprovalId() {
  return dockApproval()?.dataset.agentAsk ?? null;
}

function subscribeToDockApproval(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, { subtree: true, childList: true, attributeFilter: ["data-agent-ask"] });
  return () => observer.disconnect();
}

const noApproval = () => null;
const noSubscription = () => () => {};

export function AgentScheduledRunSummary({ run, routineName }: { run: Omit<AutomationRunCardRun, "error">; routineName: string }) {
  const model = automationRunCardModel({ name: routineName, run: { ...run, error: null } });
  return (
    <div data-agent-run={run.id} data-agent-run-state={run.status} data-agent-run-summary data-agent-line className={AGENT_ROW_INSET}>
      <PublicPart path="agents.chat.run" value={{ summary: true, running: isActiveRun(run) }}>
        <AutomationRunCard model={model} />
      </PublicPart>
    </div>
  );
}

export function AgentRunResult({ runtime, agentId, runId, routineName, active = true }: {
  runtime: AgentsRuntime; agentId: string; runId: string; routineName: string; active?: boolean;
}) {
  const query = useAgentRunQuery(runtime, agentId, runId, active);
  const receipt = query.data;
  const model = receipt ? automationRunCardModel({ name: routineName, run: receipt.run, events: receipt.events }) : null;
  const platform = usePlatform();
  const agent = useAgentDetail(runtime, agentId);
  const hasApproval = model?.issues.some((issue) => issue.kind === "approval") ?? false;
  const requests = useAgentRequestsQuery(runtime, agent ? agentId : null, Boolean(agent?.openRequestCount), hasApproval);
  const approvalId = useSyncExternalStore(
    hasApproval ? subscribeToDockApproval : noSubscription,
    hasApproval ? dockApprovalId : noApproval,
    noApproval,
  );

  function issueAction(issue: AutomationRunIssue): AutomationRunIssueAction | null {
    if (!agent) return null;
    const fix = agentRunIssueFix({ issue, agent, requests: requests.data ?? [], denBaseUrl: runtime.denBaseUrl });
    if (!fix) return null;
    if (fix.kind === "connect") {
      return {
        label: t(fix.needsConnection ? "automation_card.fix_connect" : "automation_card.fix_reconnect", { name: fix.connectionName }),
        run: () => platform.openLink(fix.url),
      };
    }
    if (approvalId !== fix.requestId) return null;
    return {
      label: t("automation_card.fix_approve"),
      run: () => {
        const approval = dockApproval();
        if (approval?.dataset.agentAsk !== fix.requestId) return;
        approval.tabIndex = -1;
        approval.scrollIntoView({ block: "nearest" });
        approval.focus({ preventScroll: true });
      },
    };
  }

  if (query.isError && !receipt) {
    return <p data-agent-run={runId} data-agent-run-state="unavailable" data-agent-line className={cn(AGENT_ROW_INSET, "text-[13px] leading-relaxed text-dls-secondary")}>{t("agents.run_unavailable", { name: routineName })}</p>;
  }
  if (!receipt || !model) {
    return (
      <p data-agent-run={runId} data-agent-run-state="working" data-agent-line className={cn(AGENT_ROW_INSET, "motion-safe:animate-pulse text-[13px] leading-relaxed text-dls-secondary")}>
        {t("agents.run_working", { name: routineName })}
      </p>
    );
  }

  const { run, revision } = receipt;
  const running = isActiveRun(run);
  const scope = JSON.stringify([runtime.denBaseUrl, runtime.organizationId, runtime.principal, agentId, run.id]);
  const messages = automationRunMessages(receipt);
  const fullResult = running ? null : run.resultSummary?.trim() || run.error?.message.trim();
  const transcriptHasResult = fullResult && messages.some((message) => message.parts.some((part) =>
    part.type === "text" && part.text.includes(runMarkdownText(fullResult))));
  const resultDetail = fullResult && fullResult !== model.outcome && !transcriptHasResult ? fullResult : null;
  const transcript = messages.length > 0 ? <AutomationRunTranscript scope={scope} running={running} messages={messages} /> : null;
  const activity = resultDetail ? <>{transcript}<p className="whitespace-pre-wrap wrap-anywhere text-dls-secondary">{resultDetail}</p></> : transcript;

  return (
    <div data-agent-run={runId} data-agent-run-state={running ? "working" : run.status} data-agent-line className={AGENT_ROW_INSET}>
      <PublicPart path="agents.chat.run" value={{ summary: false, running }}>
        <AutomationRunCard model={model} instructions={revision.instructions} issueAction={issueAction}>
          {activity}
        </AutomationRunCard>
      </PublicPart>
    </div>
  );
}

export function AgentRunEntry({ runtime, agentId, role, run, routineName }: {
  runtime: AgentsRuntime; agentId: string; role: PersonalAgentRole; run: AutomationRun; routineName: string;
}) {
  return agentRunSource(role, run) === "summary"
    ? <AgentScheduledRunSummary run={run} routineName={routineName} />
    : <AgentRunResult runtime={runtime} agentId={agentId} runId={run.id} active={isActiveRun(run)} routineName={routineName} />;
}
