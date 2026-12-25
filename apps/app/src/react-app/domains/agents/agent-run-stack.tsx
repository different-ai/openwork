import type { AutomationRun } from "@openwork/types/automations";
import type { PersonalAgentRole } from "@openwork/types/den/personal-agents";

import { AutomationRunStack } from "@/react-app/design-system/automation-run-stack";

import { AGENT_ROW_INSET, AgentRunEntry } from "./agent-run-result";
import type { AgentsRuntime } from "./agents-runtime";

export function AgentRunStack({ runtime, agentId, role, latest, earlier, nameOf }: {
  runtime: AgentsRuntime;
  agentId: string;
  role: PersonalAgentRole;
  latest: AutomationRun;
  earlier: readonly AutomationRun[];
  nameOf: (automationId: string) => string;
}) {
  const renderRun = (run: AutomationRun) => (
    <div key={run.id} className="-mx-2 md:-mx-10">
      <AgentRunEntry runtime={runtime} agentId={agentId} role={role} run={run} routineName={nameOf(run.automationId)} />
    </div>
  );
  return (
    <div className={AGENT_ROW_INSET}>
      <AutomationRunStack latest={renderRun(latest)} earlier={earlier.map((run) => ({ key: run.id, node: renderRun(run) }))} />
    </div>
  );
}
