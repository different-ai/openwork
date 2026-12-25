import { useLayoutEffect, useMemo, useState } from "react";
import type { GeneratedArtifactViewRevision, WorkflowArtifactPayload } from "@openwork/types/workflows";
import { McpAppSandboxView, type McpAppSandboxViewProps } from "@/components/chat/mcp-app-frame";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/react-app/shell/workspace-provider";
import { useDashboardTileGeometry } from "../dashboard/use-dashboard-tile-geometry";
import { useCloudArtifactHost } from "@/react-app/kernel/cloud-artifact-host";
import { useAppsIdentity } from "./use-apps";
import { currentLocale, t } from "@/i18n";

const PREVIEW_ARGUMENTS = {};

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
      <p role="status" className="text-sm text-muted-foreground">{t("apps.connect_a_workspace_to_open_the_preview")}</p>
      {presentation === "dashboard" && geometry ? <p className="mt-3 text-xs text-muted-foreground">{t("apps.updated", { value: new Date(payload.artifact.generatedAt).toLocaleString(currentLocale()) })}</p> : null}
    </>;
  }
  const frameProps: McpAppSandboxViewProps = {
    origin, app: resource, toolName: title, inputArguments: PREVIEW_ARGUMENTS, result,
    unavailableNotice: t("apps.this_artifact_could_not_open_try_reopening"),
    presentation,
  };
  if (presentation === "dashboard" && geometry) {
    return <DashboardGeneratedAppPreview key={JSON.stringify([geometry.scopeKey, geometry.entryId, workspaceId, revision.resourceUri])}
      frameProps={frameProps} geometry={geometry} workspaceId={workspaceId} generatedAt={payload.artifact.generatedAt} artifactViewId={revision.artifactViewId} />;
  }
  return <McpAppSandboxView {...frameProps} initialHeight={360} />;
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
    {layoutReady ? <McpAppSandboxView {...frameProps} initialHeight={initialHeight ?? 360}
      onHeightChange={(height) => { setHasHeight(true); recordHeight(height); }}
      onReady={() => setReady(true)} onError={() => setReady(true)} /> : null}
    <p className="mt-3 text-xs text-muted-foreground" data-testid={`dashboard-artifact-status-${artifactViewId}`}>{t("apps.updated", { value: new Date(generatedAt).toLocaleString(currentLocale()) })}</p>
    {!ready ? <div className="absolute inset-0 space-y-2 overflow-hidden bg-background pt-3" role="status" aria-label={t("apps.loading", { tool_name: frameProps.toolName })}>
      <Skeleton className="h-4 w-2/3" />
      <Skeleton className="h-24 w-full" />
    </div> : null}
  </div>;
}
