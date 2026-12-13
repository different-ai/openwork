import { ChevronRight, LockKeyhole } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { DenButton } from "../../_components/ui/button";
import { DenNotice } from "../../_components/ui/notice";
import type { DenOrgContext } from "../../_lib/den-org";
import { markFeatureUsed } from "../../_lib/feature-usage";
import { ItemPanel, ItemRowsSkeleton } from "./item-list";
import { checkTeamRollout, providerLabel, type RolloutRow } from "./team-rollout";
import { rolloutAccess } from "./team-rollout-access";
import { loadTeamRollout } from "./team-rollout-data";
import { TeamRolloutResults } from "./team-rollout-results";

export function TeamRolloutPanel({ orgId, teamId, orgContext }: {
  orgId: string;
  teamId: string;
  orgContext: DenOrgContext;
}) {
  if (orgContext.organization.id !== orgId) return null;
  const access = rolloutAccess(orgContext);
  if (access === "hidden") return null;
  if (access === "locked") {
    return (
      <DenNotice
        tone="neutral"
        presentation="inline"
        icon={LockKeyhole}
        live={false}
        className="px-0"
        message="Check rollout requires access to view teams and AI providers. Ask an organization admin for access."
      />
    );
  }

  const viewerId = orgContext.currentMember.id;
  return (
    <TeamRolloutCheck
      key={JSON.stringify([orgId, teamId, viewerId])}
      orgId={orgId}
      teamId={teamId}
      viewerId={viewerId}
    />
  );
}

type RolloutState =
  | { kind: "closed" | "loading" | "error" }
  | { kind: "results"; rows: RolloutRow[]; teamName: string; providers: { id: string; name: string }[] };

function TeamRolloutCheck({ orgId, teamId, viewerId }: { orgId: string; teamId: string; viewerId: string }) {
  const [state, setState] = useState<RolloutState>({ kind: "closed" });
  const requestRef = useRef<AbortController | null>(null);
  const resultsId = useId();
  const open = state.kind !== "closed";
  const loading = state.kind === "loading";

  useEffect(() => () => {
    requestRef.current?.abort();
    requestRef.current = null;
  }, []);

  function collapse() {
    requestRef.current?.abort();
    requestRef.current = null;
    setState({ kind: "closed" });
  }

  async function runCheck() {
    if (requestRef.current) return;
    const request = new AbortController();
    requestRef.current = request;
    setState({ kind: "loading" });
    markFeatureUsed("teamRolloutReadiness");
    const timeout = setTimeout(() => request.abort(), 30_000);
    try {
      const { team, members, teams, providers } = await loadTeamRollout(orgId, teamId, viewerId, request.signal);
      if (requestRef.current !== request) return;
      const rows = checkTeamRollout(team, members, teams, providers);
      setState({
        kind: "results", rows, teamName: team.name,
        providers: providers.filter((provider) => provider.status === "active").map((provider) => ({ id: provider.id, name: providerLabel(provider) })),
      });
    } catch {
      if (requestRef.current === request) setState({ kind: "error" });
    } finally {
      clearTimeout(timeout);
      if (requestRef.current === request) requestRef.current = null;
    }
  }

  return (
    <section className="flex flex-col gap-2" aria-label="Team rollout" data-testid="team-rollout-panel">
      <div className="flex min-h-10 items-center justify-between gap-3">
        <DenButton
          variant="plain"
          size="inline"
          aria-expanded={open}
          aria-controls={resultsId}
          onClick={open ? collapse : () => void runCheck()}
        >
          <ChevronRight aria-hidden="true" className={`size-4 motion-safe:transition-transform ${open ? "rotate-90" : ""}`} strokeWidth={1.5} />
          {open ? "Hide rollout check" : "Check rollout"}
        </DenButton>
        {open ? (
          <DenButton variant="ghost" size="sm" aria-disabled={loading} className="aria-disabled:opacity-70" onClick={() => void runCheck()}>
            {state.kind === "error" ? "Try again" : "Recheck"}
          </DenButton>
        ) : null}
      </div>
      <div id={resultsId} hidden={!open} aria-busy={loading}>
        <span role="status" className="sr-only">{state.kind === "results" ? `Checked ${state.rows.length} team members.` : loading ? "Checking assignments" : ""}</span>
        {loading ? <ItemPanel><ItemRowsSkeleton label="Checking rollout" /></ItemPanel> : null}
        {state.kind === "error" ? (
          <DenNotice tone="error" presentation="inline" className="px-0" message="Couldn't check rollout readiness." />
        ) : null}
        {state.kind === "results" ? <TeamRolloutResults rows={state.rows} teamName={state.teamName} providers={state.providers} /> : null}
      </div>
    </section>
  );
}
