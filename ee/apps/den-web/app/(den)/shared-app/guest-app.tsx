"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { guestOpen, guestRead, type GuestPage } from "@openwork/types/extension-workspace";
import { sha256 } from "@openwork/types/extensions";
import { AuthPanel } from "../_components/auth-panel";
import { SetupFrame } from "../_components/setup-frame";
import { SetupLine, SetupPanelBody, SetupQuietButton, SetupSkeletonRows } from "../_components/setup-frame-parts";
import { requestJson } from "../_lib/den-flow";
import { useDenFlow } from "../_providers/den-flow-provider";
import { guestFrame, sameAccess } from "./frame";

function Ended() {
  const { signOut } = useDenFlow();
  return <SetupFrame single title="App unavailable" description="">
    <SetupPanelBody>
      <SetupLine>Use the verified email on your invitation. If access ended, ask the owner for a new link.</SetupLine>
      <SetupQuietButton onClick={() => void signOut()}>Use another account</SetupQuietButton>
    </SetupPanelBody>
  </SetupFrame>;
}

type App = { endpoint: string; name: string; code: string; account: string };
type View = { page: GuestPage; cursor: string };

function InvitedPage({ endpoint, name, code, account }: App) {
  const cache = useQueryClient();
  const queryKey = ["invited-records", account, endpoint];
  const [failed, setFailed] = useState(false);
  const [displayed, setDisplayed] = useState<GuestPage | null>(null);
  const [frame] = useState(() => guestFrame(code, async (change, signal) => {
    const live = cache.getQueryState<View | null>(queryKey);
    if (!live?.data || live.status !== "success" || live.fetchStatus === "paused" || Date.now() - live.dataUpdatedAt > 8500) return "Reconnect and check your changes.";
    let saved = false;
    try {
      const { response } = await requestJson(endpoint + "/change", {
        method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change), signal,
      }, 12000);
      saved = response.ok;
      if (saved) return null;
      if (response.status === 403) return "You don’t have permission to make this change.";
      if (response.status === 409) return "This item changed. Check the latest version before saving.";
      return "Couldn’t confirm the save. Check the latest version before trying again.";
    } finally {
      if (!signal.aborted) {
        if (saved) await cache.refetchQueries({ queryKey, exact: true });
        else await cache.invalidateQueries({ queryKey, exact: true });
      }
    }
  }, setDisplayed, () => setFailed(true)));
  const query = useQuery<View | null>({
    queryKey, enabled: !failed,
    retry: false, gcTime: 0, staleTime: 8500, refetchOnWindowFocus: "always", refetchIntervalInBackground: true,
    refetchInterval: state => state.state.data === null ? false : state.state.error ? 3000 : 250,
    queryFn: async ({ signal }) => {
      const previous = cache.getQueryData<View | null>(queryKey);
      const url = endpoint + "/read" + (previous ? "?after=" + previous.cursor : "");
      const { response, payload } = await requestJson(url, { method: "POST", cache: "no-store", signal }, 9000);
      if ([401, 403, 404].includes(response.status)) return null;
      if (!response.ok) throw new Error("Access check unavailable.");
      const { page, cursor } = guestRead.parse(payload);
      if (page) return { page, cursor };
      if (previous?.cursor === cursor) return previous;
      throw new Error("Unrecognized app state.");
    },
  });
  if (query.data === null) return <Ended />;
  const ready = query.isSuccess && !query.isStale && !query.isPaused;
  const view = query.data;
  const visible = ready && view && displayed && (displayed === view.page || sameAccess(displayed, view.page));
  return <main className="flex h-dvh flex-col bg-[var(--dls-bg)] text-[var(--dls-text)]">
    <header className="flex min-h-14 items-center justify-between gap-3 border-b border-[var(--dls-border)] px-5">
      <strong className="truncate text-sm">{name}</strong>
      <span className="shrink-0 text-xs text-[var(--dls-text-secondary)]">Guest access</span>
    </header>
    {failed ? <div role="alert" className="m-auto max-w-sm p-5">This app couldn’t open. Refresh to try again or contact the person who invited you.</div>
      : <>
        {view && <div className={visible ? "flex min-h-0 flex-1" : "hidden"} inert={!visible}
          ref={node => { if (node && ready) frame.update(view.page, view.cursor); }}>
          <iframe className="w-full flex-1 border-0" title={name} sandbox="allow-scripts" referrerPolicy="no-referrer"
            ref={frame.attach} srcDoc={frame.srcDoc} />
        </div>}
        {query.isLoading ? <SetupSkeletonRows count={3} />
          : !ready && <div className="m-auto p-5" role="status">Checking access again. Shared records are hidden until you reconnect.</div>}
      </>}
  </main>;
}

function Invitation({ id, account }: { id: string; account: string }) {
  const endpoint = "/v1/me/extension-shares/" + id;
  const app = useQuery({
    queryKey: ["invited-app", account, id], retry: false, gcTime: 0, staleTime: Infinity,
    queryFn: async ({ signal }) => {
      const { response, payload } = await requestJson(endpoint + "/app", { method: "POST", cache: "no-store", signal });
      if ([401, 403, 404].includes(response.status)) return null;
      if (!response.ok) throw new Error("The invitation is temporarily unavailable.");
      const { program, name } = guestOpen.parse(payload);
      if (await sha256(program.code) !== program.sha256) throw new Error("The app integrity check failed.");
      return { code: program.code, name };
    },
  });
  if (app.data === null) return <Ended />;
  if (!app.data) return <SetupFrame single title="" description=""><SetupPanelBody>
    {app.isError ? <><SetupLine>We couldn’t verify this app.</SetupLine>
      <SetupQuietButton onClick={() => void app.refetch()}>Try again</SetupQuietButton></> : <SetupSkeletonRows count={3} />}
  </SetupPanelBody></SetupFrame>;
  return <InvitedPage account={account} endpoint={endpoint} {...app.data} />;
}

export function GuestApp({ id }: { id: string | null }) {
  const { user, sessionHydrated, memberAuthCheckStatus, runtimeConfigLoaded } = useDenFlow();
  const ready = sessionHydrated && runtimeConfigLoaded;
  if (id && ready && user && memberAuthCheckStatus !== "error") {
    return <Invitation key={user.id + "/" + id} id={id} account={user.id} />;
  }
  return <SetupFrame single title={!id ? "Invalid link" : ready ? "Open your invitation" : ""} description="">
    <SetupPanelBody>
      {!id ? <SetupLine>Ask the app owner for a new invitation.</SetupLine>
        : memberAuthCheckStatus === "error" ? <SetupLine>Couldn’t verify this account. Refresh to try again.</SetupLine>
        : !ready ? <SetupSkeletonRows count={2} />
        : <><SetupLine>Use the email address you were invited with. Opening this app won’t join the organization.</SetupLine>
          <AuthPanel bare hideIntro emailFirstFlow /></>}
    </SetupPanelBody>
  </SetupFrame>;
}
