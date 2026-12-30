import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useHostedWebRuntime } from "@/react-app/kernel/hosted-web-runtime";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { GeneratedAppPreview } from "./generated-app-preview";
import type { GeneratedArtifactView, GeneratedArtifactViewRevision } from "@openwork/types/workflows";
import { McpAppTile, type DashboardLaunchEndpoint } from "../dashboard/mcp-app-tile";
import { liveGeneratedAppEntry, liveGeneratedAppCacheScope, nextViewerDayBoundary, viewerLocalDate } from "./live-generated-app-model";
export { isLiveGeneratedApp } from "./live-generated-app-model";
import { useAppsClient } from "./use-apps";
import { DashboardTileShell, type DashboardTileActions } from "../dashboard/dashboard-tile-shell";

export function LiveGeneratedApp({ view, revision, fallbackEndpoints, renderActions }: {
  renderActions?: DashboardTileActions;
  view: GeneratedArtifactView;
  revision: GeneratedArtifactViewRevision;
  fallbackEndpoints?: DashboardLaunchEndpoint[];
}) {
  const { client, orgId, scope, identityVerified } = useAppsClient();
  const cloud = useHostedWebRuntime() === "cloud";
  const { timeZone, now } = useViewerDay();
  const entry = liveGeneratedAppEntry(view, revision, timeZone, now);
  const cacheScopeKey = liveGeneratedAppCacheScope(scope);
  const detail = useQuery({
    queryKey: ["cloud-live-artifact", ...scope, entry.id],
    enabled: cloud && identityVerified && Boolean(client && orgId),
    retry: false,
    queryFn: () => {
      if (!client || !orgId) throw new Error("Sign in to open this artifact.");
      return client.getSavedApp(orgId, view.id, { revisionId: revision.id, timeZone });
    },
  });
  if (!client || !orgId || !scope[1]) return null;
  if (cloud) {
    if (!identityVerified) return null;
    const data = detail.isError ? null : detail.data;
    return <DashboardTileShell title={view.title} renderActions={renderActions} onRefresh={() => void detail.refetch()} refreshing={detail.isFetching}>
      {data?.html && data.payload && data.revision
        ? <GeneratedAppPreview html={data.html} payload={data.payload} title={view.title} revision={data.revision} presentation="dashboard" />
        : <PublicPart path="catalog.preview.cloudStatus" value={{ loading: detail.isPending, failed: detail.isError }}>
            <p role="status" className="text-sm text-muted-foreground">{detail.isPending ? "Loading artifact…" : data?.previewNotice ?? "This artifact could not be loaded. Try again."}</p>
          </PublicPart>}
    </DashboardTileShell>;
  }
  return <McpAppTile key={JSON.stringify([cacheScopeKey, entry.id])} entry={entry} cacheScopeKey={cacheScopeKey} fallbackEndpoints={fallbackEndpoints} renderActions={renderActions} />;
}

export function useViewerDay() {
  const read = () => ({ timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, now: Date.now() });
  const [viewer, setViewer] = useState(read);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const recheck = () => {
      clearTimeout(timer);
      const next = read();
      setViewer((previous) => previous.timeZone === next.timeZone
        && viewerLocalDate(previous.timeZone, previous.now) === viewerLocalDate(next.timeZone, next.now) ? previous : next);
      timer = setTimeout(recheck, nextViewerDayBoundary(next.timeZone, next.now) - next.now);
    };
    recheck();
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, []);
  return viewer;
}
