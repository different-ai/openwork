import { DenBadge, type DenBadgeTone } from "../../_components/ui/badge";
import { useState } from "react";
import { DenSelect } from "../../_components/ui/select";
import { forProvider, type RolloutRow } from "./team-rollout";

const statuses: Record<RolloutRow["status"], { label: string; tone: DenBadgeTone }> = {
  assigned: { label: "Assigned", tone: "neutral" },
  unassigned: { label: "No assignment", tone: "warning" },
  invited: { label: "Invited", tone: "neutral" },
  unknown: { label: "Unknown", tone: "warning" },
};

const summaryOrder = ["assigned", "unassigned", "invited", "unknown"] as const;
const exceptionOrder = ["unassigned", "unknown", "invited", "assigned"] as const;

export function TeamRolloutResults({ rows, teamName, providers }: {
  rows: RolloutRow[];
  teamName: string;
  providers: { id: string; name: string }[];
}) {
  const [providerId, setProviderId] = useState("");
  const byStatus: Record<RolloutRow["status"], RolloutRow[]> = {
    assigned: [],
    unassigned: [],
    invited: [],
    unknown: [],
  };
  for (const row of forProvider(rows, providerId)) byStatus[row.status].push(row);

  return (
    <section aria-label={`Rollout check for ${teamName}`} className="grid min-w-0 gap-3 text-[13px]">
      <p className="text-[var(--dls-text-secondary)]">
        Checks team membership and active AI Gateway provider assignments only. Does not verify sign-in or workflows.
      </p>
      {!rows.length ? (
        <p className="break-words text-foreground">No members or pending invitations on {teamName}. Add or invite a member to check their assignment.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <dl aria-live="polite" aria-atomic="true" className="flex flex-wrap gap-x-4 gap-y-1">
              {summaryOrder.map((status) => (
                <div key={status} className="flex items-baseline gap-1.5">
                  <dt className="text-[var(--dls-text-secondary)]">{statuses[status].label}</dt>
                  <dd className="font-semibold tabular-nums text-foreground">{byStatus[status].length}</dd>
                </div>
              ))}
            </dl>
            {providers.length > 1 ? (
              <DenSelect size="sm" className="max-w-full sm:w-52" aria-label="Check assignments for provider" value={providerId} onChange={(event) => setProviderId(event.target.value)}>
                <option value="">Any active provider</option>
                {providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
              </DenSelect>
            ) : null}
          </div>
          <ul aria-label="Member results" className="divide-y divide-border border-t border-border">
            {exceptionOrder.flatMap((status) => byStatus[status].map((row) => (
              <li key={row.memberId} className="min-w-0 py-2.5">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <p className="min-w-0 break-words font-medium text-foreground">{row.name}</p>
                  <DenBadge size="sm" tone={statuses[status].tone} className="shrink-0">{statuses[status].label}</DenBadge>
                </div>
                <p className="mt-0.5 break-words text-[var(--dls-text-secondary)]">
                  {row.reason}
                </p>
              </li>
            )))}
          </ul>
        </>
      )}
    </section>
  );
}
