"use client";

import { useGuestView } from "../_lib/use-guest-view";
import { workspaceGuestResponse, type WorkspaceGuestView } from "@openwork/types/extension-workspace";
import { AuthPanel } from "../_components/auth-panel";
import { SetupFrame } from "../_components/setup-frame";
import { SetupLine, SetupPanelBody, SetupSkeletonRows } from "../_components/setup-frame-parts";
import { useDenFlow } from "../_providers/den-flow-provider";

function SharedRecords({ id, account }: { id: string; account: string }) {
  const query = useGuestView<WorkspaceGuestView>(
    ["shared-workspace", account, id], "/v1/me/extension-shares/" + id + "/view", payload => {
      const { live, ...result } = workspaceGuestResponse.parse(payload);
      return { live, cursor: result.cursor, view: "rows" in result ? result : undefined };
    },
  );
  if (query.isLoading) return <SetupSkeletonRows count={3} />;
  if (!query.ready && query.data !== null) {
    return <SetupLine>Checking your access again. The shared records are hidden until you reconnect.</SetupLine>;
  }
  if (!query.data) return <SetupLine>This link is unavailable. Use the verified email it was shared with or ask the owner for a new link.</SetupLine>;
  const { name, collection, rows } = query.data;
  return <article className="grid min-w-0 gap-4 text-left [overflow-wrap:anywhere]">
    <header className="grid gap-1">
      <span className="text-xs text-[var(--dls-text-secondary)]">{collection[0].toUpperCase() + collection.slice(1)} · View only</span>
      <h1 className="text-xl font-semibold tracking-tight">{name}</h1>
    </header>
    {rows.length === 0 ? <p className="text-sm">Nothing shared here yet.</p> : null}
    {rows.map(row => <dl key={row.id} className="grid gap-3 border-t border-[var(--dls-border)] pt-4">
      {Object.entries(row.data).map(([key, value]) => <div key={key} className="grid gap-1">
        <dt className={key === "text" ? "sr-only" : "text-xs font-medium text-[var(--dls-text-secondary)]"}>{key}</dt>
        <dd className="whitespace-pre-wrap text-sm leading-relaxed">{String(value ?? "—")}</dd>
      </div>)}
    </dl>)}
  </article>;
}

export function GuestWorkspace({ id }: { id: string | null }) {
  const { user, sessionHydrated, memberAuthCheckStatus, runtimeConfigLoaded } = useDenFlow();
  const ready = sessionHydrated && runtimeConfigLoaded;
  return <SetupFrame single title={!id ? "Invalid link" : ready && !user ? "Sign in to view" : ""} description="">
    <SetupPanelBody>
      {!id ? <SetupLine>Ask the owner for a new link.</SetupLine>
        : memberAuthCheckStatus === "error" ? <SetupLine>Couldn’t verify this account. Refresh to try again.</SetupLine>
        : !ready ? <SetupSkeletonRows count={2} />
        : user ? <SharedRecords key={user.id} id={id} account={user.id} />
        : <><SetupLine>Use the verified email the owner shared this with.</SetupLine>
          <AuthPanel bare hideIntro emailFirstFlow signInOnly /></>}
    </SetupPanelBody>
  </SetupFrame>;
}
