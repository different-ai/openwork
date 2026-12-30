import { useRef, useState, type ReactNode } from "react";
import { featureAnalytics } from "@/app/lib/analytics";
import { useNavigate } from "react-router";
import { AppActionsMenu, getAppUpdatePrompt } from "./app-actions-menu";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { useAppsClient, dashboardManagementReason } from "./use-apps";
import type { DashboardLaunchEndpoint } from "../dashboard/mcp-app-tile";
import { loadSavedAppForDisplay, viewerLocalDate } from "./live-generated-app-model";
import { LiveGeneratedApp, isLiveGeneratedApp, useViewerDay } from "./live-generated-app";
import { GeneratedAppPreview } from "./generated-app-preview";
import { ArtifactWindow, WindowActions } from "@/react-app/shell/artifact-window";
import { DashboardConnectionCard } from "../dashboard/dashboard-connection-card";
import { connectionCardPayloadFromChatToolResult } from "@/components/tools/error-attribution";

export type AppReference = { appId: string; revisionId?: string; receiptId?: string };

export function AppArtifact({ appId, revisionId, receiptId, onClose, onAsk, fallbackEndpoints, detached }: AppReference & { detached?: boolean; fallbackEndpoints?: DashboardLaunchEndpoint[]; onClose?: () => void; onAsk?: (prompt: string) => Promise<void> }) {
  const { client, orgId, scope, canManage } = useAppsClient();
  const navigate = useNavigate();
  const { timeZone, now } = useViewerDay();
  const cache = useQueryClient();
  const [saveOpen, setSaveOpen] = useState(false);
  const [name, setName] = useState("");
  const [useInWorkflow, setUseInWorkflow] = useState(true);
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const ask = async (prompt: string) => {
    if (!onAsk || asking) return;
    setAsking(true); setAskError(null);
    try { await onAsk(prompt); }
    catch (cause) { setAskError(cause instanceof Error ? cause.message : "Could not open a conversation. Try again."); }
    finally { setAsking(false); }
  };
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ["app-preview", ...scope, appId, revisionId, receiptId, timeZone, viewerLocalDate(timeZone, now)],
    enabled: Boolean(client && orgId),
    queryFn: () => {
      if (!client || !orgId) throw new Error("Sign in to open this artifact.");
      return loadSavedAppForDisplay(client, orgId, appId, { revisionId, receiptId, timeZone });
    },
  });
  const app = query.isError ? undefined : query.data;
  const openedApp = useRef<string | null>(null);
  const recordOpenedApp = (node: HTMLElement | null) => {
    if (!node || !app?.revision || app.runError || openedApp.current === appId) return;
    const ready = Boolean(app.html && app.payload)
      || (app.view.activeRevisionId === app.revision.id && isLiveGeneratedApp(app.view));
    if (!ready) return;
    openedApp.current = appId;
    featureAnalytics.artifactOpened();
  };
  const toolName = `openwork-cloud_run_artifact_${appId}`;
  const connectionOutput = app?.runError?.connectionCard;
  const connection = connectionCardPayloadFromChatToolResult(toolName, connectionOutput);
  const updatePrompt = canManage ? getAppUpdatePrompt(app) : undefined;
  const onUpdate = onAsk && updatePrompt ? () => void ask(updatePrompt) : undefined;
  const revision = app?.revision;
  const saved = Boolean(revision && app?.view.activeRevisionId === revision.id);
  const save = useMutation({
    mutationFn: async () => {
      if (!canManage || !app?.canManage) throw new Error(dashboardManagementReason);
      if (!client || !orgId || !app || !revision) throw new Error("The artifact is not ready to save yet.");
      return client.saveApp(orgId, appId, { revisionId: revision.id, title: name.trim(), useInWorkflow, expectedActiveRevisionId: app.view.activeRevisionId });
    },
    onSuccess: async (view) => {
      setSaveOpen(false);
      setConfirmation(view.useInWorkflow
        ? "Saved to your dashboard. Your artifact is ready to use."
        : "Saved to your dashboard. Open it whenever you need it.");
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["app-preview", ...scope, appId] }),
        cache.invalidateQueries({ queryKey: ["saved-apps", ...scope] }),
      ]);
    },
  });
  if (!client || !orgId) return <p className="p-6 text-sm text-muted-foreground">Sign in to open this artifact.</p>;
  if (query.isPending) return <p className="flex items-center gap-2 p-6 text-sm" role="status"><Loader2 className="size-4 animate-spin" />Preparing artifact preview…</p>;
  if (!app) return <div className="space-y-3 p-6"><p role="alert" className="text-sm">{query.error instanceof Error ? query.error.message : "This artifact could not be opened."}</p><Button variant="outline" onClick={() => void query.refetch()}>Try again</Button></div>;
  const renderPreview = (popOutControl: ReactNode, floating: boolean) => {
    const actions = <>
      {canManage && app.canManage && !saved ? <Button size="sm" disabled={!revision || revision.buildStatus !== "ready"} onClick={() => {
        setName(app.view.title); setUseInWorkflow(app.view.activeRevisionId ? app.view.useInWorkflow !== false : true); setSaveOpen(true); save.reset();
      }}>{app.view.activeRevisionId ? "Save changes" : "Save"}</Button> : null}
      <AppActionsMenu appId={appId} title={app.view.title} canManage={app.canManage} canDelete={app.canManage && app.view.status !== "retired"}
        busy={asking} onUpdate={onUpdate} onDeleted={onClose ?? (() => navigate("/dashboard"))}
        onRun={onAsk && saved ? () => void ask(`Run my saved artifact “${app.view.title}” with fresh data and show the new results in the saved artifact.`) : undefined}
        onEdit={onAsk ? () => void ask(`Help me improve my saved artifact “${app.view.title}”. Read its existing source, ask what I want to change, and show a draft preview for me to save.`) : undefined} />
      {floating ? null : popOutControl}
      {onClose && !floating ? <Button variant="ghost" size="icon-sm" className="text-muted-foreground" onClick={onClose} aria-label="Close artifact"><X className="size-4" /></Button> : null}
    </>;
    return <section ref={recordOpenedApp} className="flex min-h-0 flex-1 flex-col bg-background" aria-label={`${app.view.title} app`}>
    {floating ? <WindowActions>
      {saved ? null : <span className="px-1 text-xs whitespace-nowrap text-muted-foreground">{app.view.activeRevisionId ? "Unsaved changes" : "Draft"}</span>}
      {actions}
    </WindowActions> : <header className="flex items-center gap-2 border-b px-4 py-3" data-app-header>
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-sm font-medium" title={app.view.title}>{app.view.title}</h2>
        <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground whitespace-nowrap">
          {saved ? <><Check className="size-3 shrink-0" />Saved artifact</> : app.view.activeRevisionId ? "Unsaved changes" : "Artifact draft"}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">{actions}</div>
    </header>}
    <div className="min-h-0 flex-1 space-y-4 overflow-auto p-4">
      {askError ? <p role="alert" className="text-sm text-destructive">{askError}</p> : null}
      {confirmation ? <p role="status" className="rounded-lg bg-muted p-3 text-sm">{confirmation}</p> : null}
      {floating ? null : <p className="text-xs text-muted-foreground">{saved && isLiveGeneratedApp(app.view) ? "Live results · Refresh to fetch the latest data." : `${saved ? "Results" : "Preview"} · Changes inside this view stay in the preview.`}</p>}
      {connection ? <DashboardConnectionCard toolName={toolName} toolCallId={`preview-${appId}-${revisionId ?? "active"}`} output={connectionOutput}
        onConnected={() => { void query.refetch(); }} /> : app.runError ? <div className="space-y-3"><p role="alert" className="text-sm">{app.previewNotice || "This preview could not be run. Try again."}</p><Button variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>Try again</Button></div> : saved && isLiveGeneratedApp(app.view) && revision ? <LiveGeneratedApp view={app.view} revision={revision} fallbackEndpoints={fallbackEndpoints} /> : app.html && app.payload && revision ? <GeneratedAppPreview html={app.html} payload={app.payload} title={app.view.title} revision={revision} /> : <div className="flex flex-wrap items-center gap-3">
        <p role="status" className="text-sm text-muted-foreground">{app.previewNotice}</p>
        {onUpdate ? <Button variant="outline" size="sm" disabled={asking} onClick={onUpdate}>{asking ? "Opening conversation…" : "Update artifact"}</Button> : null}
      </div>}
      {canManage && app.canManage && !saved ? <p className="text-xs text-muted-foreground">Your draft is kept. Ask for changes in the conversation, then save the artifact to use it again.</p> : null}
    </div>
    <Dialog open={canManage && app.canManage && saveOpen} onOpenChange={(open) => { if (!save.isPending) setSaveOpen(open); }}>
      <DialogContent>
        <form onSubmit={(event) => { event.preventDefault(); if (name.trim() && !save.isPending) save.mutate(); }}>
          <DialogHeader><DialogTitle>{app.view.activeRevisionId ? "Save changes" : "Save to your dashboard"}</DialogTitle><DialogDescription>Save this artifact for future use. Each new run supplies fresh results.</DialogDescription></DialogHeader>
          <div className="space-y-5 py-5">
            <div className="space-y-2"><Label htmlFor={`app-name-${appId}`}>Artifact name</Label><Input id={`app-name-${appId}`} value={name} onChange={(event) => setName(event.target.value)} maxLength={255} required autoFocus disabled={save.isPending} /><p className="text-xs text-muted-foreground">My dashboard · Sharing stays the same</p></div>
            <label className="flex items-start gap-3"><Checkbox checked={useInWorkflow} onCheckedChange={(checked) => setUseInWorkflow(checked === true)} disabled={save.isPending} /><span className="text-sm">Use this view for future results<span className="mt-1 block text-xs text-muted-foreground">New results will use this layout. Saving does not start or schedule a run.</span></span></label>
            {app.view.activeRevisionId ? <p className="text-xs text-muted-foreground">Already-open results keep their current artifact version.</p> : null}
            {save.error ? <p role="alert" className="text-sm text-destructive">{save.error instanceof Error ? save.error.message : "The artifact could not be saved. Try again."}</p> : null}
          </div>
          <DialogFooter><Button type="button" variant="outline" disabled={save.isPending} onClick={() => setSaveOpen(false)}>Cancel</Button><Button type="submit" disabled={!name.trim() || save.isPending}>{save.isPending ? "Saving…" : app.view.activeRevisionId ? "Save changes" : "Save"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </section>;
  };
  if (detached) return renderPreview(null, true);
  return <ArtifactWindow title={app.view.title} artifactKey={JSON.stringify([appId, revisionId, receiptId])}
    detached={close => <AppArtifact detached appId={appId} revisionId={revisionId} receiptId={receiptId}
      fallbackEndpoints={fallbackEndpoints} onAsk={onAsk} onClose={close} />}>
    {renderPreview}
  </ArtifactWindow>;
}
