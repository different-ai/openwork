/** @jsxImportSource react */
import { automationRunCardModel } from "@openwork/types/automation-run-card";
import type { AutomationRunReceipt } from "@openwork/types/automations";
import { useNavigate } from "react-router";

import { readDenSettings } from "@/app/lib/den";
import { AutomationRunCard } from "@/react-app/design-system/automation-run-card";
import { t } from "@/i18n";
import { usePlatform } from "@/react-app/kernel/platform";
import { automationsRoute } from "@/react-app/shell/workspace-routes";
import { automationRunConnectionFix } from "./automation-format";

export function SessionAutomationRunCard({ receipt }: { receipt: AutomationRunReceipt }) {
  const { automation, run, events, revision } = receipt;
  const navigate = useNavigate();
  const platform = usePlatform();

  return (
    <AutomationRunCard
      model={automationRunCardModel({ name: automation.name, run, events })}
      instructions={revision.instructions}
      issueAction={(issue) => {
        if (issue.kind !== "connection" || !issue.connectionId || !issue.connectionName) return null;
        const fix = automationRunConnectionFix(run, events.filter((event) => event.payload.connectionId === issue.connectionId), readDenSettings().baseUrl);
        return fix ? {
          label: t(issue.needsConnection ? "automation_card.fix_connect" : "automation_card.fix_reconnect", { name: issue.connectionName }),
          run: () => platform.openLink(fix.url),
        } : null;
      }}
      onOpen={() => navigate(`${automationsRoute()}?${new URLSearchParams({ automation: automation.id, run: run.id })}`)}
    />
  );
}
