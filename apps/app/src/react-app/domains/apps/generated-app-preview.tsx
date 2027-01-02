import { useLayoutEffect, useMemo, useState } from "react";
import type { GeneratedArtifactViewRevision, WorkflowArtifactPayload } from "@openwork/types/workflows";
import { McpAppSurface, type McpAppSandboxViewProps } from "@/components/chat/mcp-app-frame";
import { McpAppLoading } from "@/components/chat/mcp-app-loading";
import { Skeleton } from "@/components/ui/skeleton";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { useWorkspace } from "@/react-app/shell/workspace-provider";
import { useDashboardTileGeometry } from "../dashboard/use-dashboard-tile-geometry";
import { useCloudArtifactHost } from "@/react-app/kernel/cloud-artifact-host";
import { useAppsIdentity } from "./use-apps";

const PREVIEW_ARGUMENTS = {};
const PREVIEW_HEIGHT = 360;

export type GeneratedAppPreviewGeometry = { scopeKey: string; entryId: string };

export function GeneratedAppPreview({ html, payload, title, revision, presentation = "inline", geometry }: {
  presentation?: "inline" | "dashboard";
  geometry?: GeneratedAppPreviewGeometry;
  html: string;
  payload: WorkflowArtifactPayload;
  title: string;
  revision: GeneratedArtifactViewRevision;
}) {
  const workspace = useWorkspace();
  const cloudHost = useCloudArtifactHost(useAppsIdentity());
  const openworkServerClient = cloudHost?.client ?? workspace.openworkServerClient;
  const workspaceId = cloudHost?.workspaceId ?? workspace.workspaceId;
  const resource = useMemo(() => ({
    serverName: "openwork",
    toolName: `render_artifact_${revision.artifactViewId}`,
    resourceUri: revision.resourceUri,
    html,
    csp: revision.csp,
    prefersBorder: true,
  }), [html, revision]);
  const result = useMemo(() => ({ content: [], structuredContent: payload }), [payload]);
  const origin = useMemo(() => openworkServerClient
    ? { client: openworkServerClient, workspaceId, sessionId: null, readOnly: true }
    : null, [openworkServerClient, workspaceId]);
  if (!origin || !workspaceId) {
    return <>
      <PublicPart path="catalog.preview.disconnected" value={{ label: "Connect a workspace to open the preview." }}>
        {({ label }) => <p role="status" className="text-sm text-muted-foreground">{label}</p>}
      </PublicPart>
      {presentation === "dashboard" && geometry ? <PublicPart path="catalog.preview.updated" value={{ label: "Updated" }}>
        {({ label }) => <p className="mt-3 text-xs text-muted-foreground">{label} {new Date(payload.artifact.generatedAt).toLocaleString()}</p>}
      </PublicPart> : null}
    </>;
  }
  const frameProps: McpAppSandboxViewProps = {
    origin, app: resource, toolName: title, inputArguments: PREVIEW_ARGUMENTS, result,
    unavailableNotice: "This artifact could not open. Try reopening it, or ask OpenWork to fix the preview.",
    presentation,
  };
  if (presentation === "dashboard" && geometry) {
    return <DashboardGeneratedAppPreview key={JSON.stringify([geometry.scopeKey, geometry.entryId, workspaceId, revision.artifactViewId])}
      frameProps={frameProps} geometry={geometry} workspaceId={workspaceId} generatedAt={payload.artifact.generatedAt} artifactViewId={revision.artifactViewId} />;
  }
  return <McpAppSurface key={revision.artifactViewId} view={{ ...frameProps, initialHeight: PREVIEW_HEIGHT }}
    placeholder={<McpAppLoading height={PREVIEW_HEIGHT} />} />;
}

function DashboardGeneratedAppPreview({ frameProps, geometry, workspaceId, generatedAt, artifactViewId }: {
  frameProps: McpAppSandboxViewProps;
  geometry: GeneratedAppPreviewGeometry;
  workspaceId: string;
  generatedAt: string;
  artifactViewId: string;
}) {
  const { ref, initialHeight, reservedHeight, recordHeight } = useDashboardTileGeometry(geometry.scopeKey, geometry.entryId, workspaceId);
  const [layoutReady, setLayoutReady] = useState(false);
  const [ready, setReady] = useState(false);
  const [hasHeight, setHasHeight] = useState(false);
  useLayoutEffect(() => { setLayoutReady(true); }, []);
  return <div ref={ref} className="relative min-w-0" style={{ minHeight: !ready && !hasHeight ? reservedHeight : undefined }} aria-busy={!ready}>
    {layoutReady ? <McpAppSurface view={{ ...frameProps, initialHeight: initialHeight ?? PREVIEW_HEIGHT,
      onHeightChange: (height) => { setHasHeight(true); recordHeight(height); },
      onReady: () => setReady(true), onError: () => setReady(true) }} /> : null}
    <PublicPart path="catalog.preview.updated" value={{ label: "Updated" }}>
      {({ label }) => <p className="mt-3 text-xs text-muted-foreground" data-testid={`dashboard-artifact-status-${artifactViewId}`}>{label} {new Date(generatedAt).toLocaleString()}</p>}
    </PublicPart>
    {!ready ? <PublicPart path="catalog.preview.loading" value={{}}>
      <div className="absolute inset-0 space-y-2 overflow-hidden bg-background pt-3" role="status" aria-label={`Loading ${frameProps.toolName}`}>
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-24 w-full" />
      </div>
    </PublicPart> : null}
  </div>;
}
