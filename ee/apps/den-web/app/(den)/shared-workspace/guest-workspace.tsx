"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { workspaceGuestResponse, type WorkspaceGuestView } from "@openwork/types/extension-workspace";
import { AuthPanel } from "../_components/auth-panel";
import { SetupFrame } from "../_components/setup-frame";
import { SetupLine, SetupPanelBody, SetupSkeletonRows } from "../_components/setup-frame-parts";
import { requestJson } from "../_lib/den-flow";
import { useDenFlow } from "../_providers/den-flow-provider";

function SharedRecords({ id, account }: { id: string; account: string }) {
  const cache = useQueryClient();
  const queryKey = ["shared-workspace", account, id];
  const query = useQuery<WorkspaceGuestView | null>({
    queryKey,
    retry: false, gcTime: 0, staleTime: 8500, refetchOnWindowFocus: "always",
    refetchIntervalInBackground: true,
    refetchInterval: state => state.state.data === null ? false : state.state.error ? 3000 : 250,
    queryFn: async ({ signal }) => {
      const previous = cache.getQueryData<WorkspaceGuestView | null>(queryKey);
      const path = "/v1/me/extension-shares/" + id + "/view";
      const { response, payload } = await requestJson(previous ? path + "?after=" + previous.cursor : path, {
        method: "POST", cache: "no-store", signal,
      }, 9000);
      if ([401, 403, 404].includes(response.status)) return null;
      if (!response.ok) throw new Error("Unavailable");
      const next = workspaceGuestResponse.parse(payload);
      if ("rows" in next) return next;
      if (previous && next.cursor === previous.cursor) return previous;
      throw new Error("Unexpected response");
    },
  });
  if (query.isLoading) return <SetupSkeletonRows count={3} />;
  if (!query.isSuccess || query.isStale || query.isPaused) {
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
