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
import { ArtifactWindow } from "@/react-app/shell/artifact-window";
import { DashboardConnectionCard } from "../dashboard/dashboard-connection-card";
import { connectionCardPayloadFromChatToolResult } from "@/components/tools/error-attribution";
import { t } from "@/i18n";

export type AppReference = { appId: string; revisionId?: string; receiptId?: string };

export function AppArtifact({ appId, revisionId, receiptId, onClose, onAsk, fallbackEndpoints }: AppReference & { fallbackEndpoints?: DashboardLaunchEndpoint[]; onClose?: () => void; onAsk?: (prompt: string) => Promise<void> }) {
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
    catch (cause) { setAskError(cause instanceof Error ? cause.message : t("apps.could_not_open_a_conversation_try_again")); }
    finally { setAsking(false); }
  };
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ["app-preview", ...scope, appId, revisionId, receiptId, timeZone, viewerLocalDate(timeZone, now)],
    enabled: Boolean(client && orgId),
    queryFn: () => {
      if (!client || !orgId) throw new Error(t("common.sign_in_to_open_this_artifact"));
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
      if (!canManage || !app?.canManage) throw new Error(dashboardManagementReason());
      if (!client || !orgId || !app || !revision) throw new Error(t("apps.the_artifact_is_not_ready_to_save"));
      return client.saveApp(orgId, appId, { revisionId: revision.id, title: name.trim(), useInWorkflow, expectedActiveRevisionId: app.view.activeRevisionId });
    },
    onSuccess: async (view) => {
      setSaveOpen(false);
      setConfirmation(view.useInWorkflow
        ? t("apps.saved_to_your_dashboard_your_artifact_is")
        : t("apps.saved_to_your_dashboard_open_it_whenever"));
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["app-preview", ...scope, appId] }),
        cache.invalidateQueries({ queryKey: ["saved-apps", ...scope] }),
      ]);
    },
  });
  if (!client || !orgId) return <p className="p-6 text-sm text-muted-foreground">{t("common.sign_in_to_open_this_artifact")}</p>;
  if (query.isPending) return <p className="flex items-center gap-2 p-6 text-sm" role="status"><Loader2 className="size-4 animate-spin" />{t("apps.preparing_artifact_preview")}</p>;
  if (!app) return <div className="space-y-3 p-6"><p role="alert" className="text-sm">{query.error instanceof Error ? query.error.message : t("apps.this_artifact_could_not_be_opened")}</p><Button variant="outline" onClick={() => void query.refetch()}>{t("common.try_again")}</Button></div>;
  const renderPreview = (popOutControl: ReactNode, floating: boolean) => <section ref={recordOpenedApp} className="flex min-h-0 flex-1 flex-col bg-background" aria-label={t("apps.app", { title: app.view.title })}>
    <header className="flex items-center gap-2 border-b px-4 py-3" data-app-header>
      <div className="min-w-0 flex-1">
        {floating ? null : <h2 className="truncate text-sm font-medium" title={app.view.title}>{app.view.title}</h2>}
        <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground whitespace-nowrap">
          {saved ? <><Check className="size-3 shrink-0" />{t("apps.saved_artifact")}</> : app.view.activeRevisionId ? t("apps.unsaved_changes") : t("apps.artifact_draft")}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {canManage && app.canManage && !saved ? <Button size="sm" disabled={!revision || revision.buildStatus !== "ready"} onClick={() => {
          setName(app.view.title); setUseInWorkflow(app.view.activeRevisionId ? app.view.useInWorkflow !== false : true); setSaveOpen(true); save.reset();
        }}>{app.view.activeRevisionId ? t("common.save_changes") : t("common.save")}</Button> : null}
        <AppActionsMenu appId={appId} title={app.view.title} canManage={app.canManage} canDelete={app.canManage && app.view.status !== "retired"}
          busy={asking} onUpdate={onUpdate} onDeleted={onClose ?? (() => navigate("/dashboard"))}
          onRun={onAsk && saved ? () => void ask(t("apps.run_my_saved_artifact_with_fresh_data", { title: app.view.title })) : undefined}
          onEdit={onAsk ? () => void ask(t("apps.help_me_improve_my_saved_artifact_read", { title: app.view.title })) : undefined} />
        {popOutControl}
        {onClose && !floating ? <Button variant="ghost" size="icon-sm" className="text-muted-foreground" onClick={onClose} aria-label={t("common.close_artifact")}><X className="size-4" /></Button> : null}
      </div>
    </header>
    <div className="min-h-0 flex-1 space-y-4 overflow-auto p-4">
      {askError ? <p role="alert" className="text-sm text-destructive">{askError}</p> : null}
      {confirmation ? <p role="status" className="rounded-lg bg-muted p-3 text-sm">{confirmation}</p> : null}
      <p className="text-xs text-muted-foreground">{saved && isLiveGeneratedApp(app.view) ? t("apps.live_results_refresh_to_fetch_the_latest") : (saved ? t("apps.results_changes_inside_this_view_stay_in") : t("apps.preview_changes_inside_this_view_stay_in"))}</p>
      {connection ? <DashboardConnectionCard toolName={toolName} toolCallId={`preview-${appId}-${revisionId ?? "active"}`} output={connectionOutput}
        onConnected={() => { void query.refetch(); }} /> : app.runError ? <div className="space-y-3"><p role="alert" className="text-sm">{app.previewNotice || t("apps.this_preview_could_not_be_run_try")}</p><Button variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>{t("common.try_again")}</Button></div> : saved && isLiveGeneratedApp(app.view) && revision ? <LiveGeneratedApp view={app.view} revision={revision} fallbackEndpoints={fallbackEndpoints} /> : app.html && app.payload && revision ? <GeneratedAppPreview html={app.html} payload={app.payload} title={app.view.title} revision={revision} /> : <div className="flex flex-wrap items-center gap-3">
        <p role="status" className="text-sm text-muted-foreground">{app.previewNotice}</p>
        {onUpdate ? <Button variant="outline" size="sm" disabled={asking} onClick={onUpdate}>{asking ? t("common.opening_conversation") : t("common.update_artifact")}</Button> : null}
      </div>}
      {canManage && app.canManage && !saved ? <p className="text-xs text-muted-foreground">{t("apps.your_draft_is_kept_ask_for_changes")}</p> : null}
    </div>
    <Dialog open={canManage && app.canManage && saveOpen} onOpenChange={(open) => { if (!save.isPending) setSaveOpen(open); }}>
      <DialogContent>
        <form onSubmit={(event) => { event.preventDefault(); if (name.trim() && !save.isPending) save.mutate(); }}>
          <DialogHeader><DialogTitle>{app.view.activeRevisionId ? t("common.save_changes") : t("apps.save_to_your_dashboard")}</DialogTitle><DialogDescription>{t("apps.save_this_artifact_for_future_use_each")}</DialogDescription></DialogHeader>
          <div className="space-y-5 py-5">
            <div className="space-y-2"><Label htmlFor={`app-name-${appId}`}>{t("apps.artifact_name")}</Label><Input id={`app-name-${appId}`} value={name} onChange={(event) => setName(event.target.value)} maxLength={255} required autoFocus disabled={save.isPending} /><p className="text-xs text-muted-foreground">{t("apps.my_dashboard_sharing_stays_the_same")}</p></div>
            <label className="flex items-start gap-3"><Checkbox checked={useInWorkflow} onCheckedChange={(checked) => setUseInWorkflow(checked === true)} disabled={save.isPending} /><span className="text-sm">{t("apps.use_this_view_for_future_results")}<span className="mt-1 block text-xs text-muted-foreground">{t("apps.new_results_will_use_this_layout_saving")}</span></span></label>
            {app.view.activeRevisionId ? <p className="text-xs text-muted-foreground">{t("apps.already_open_results_keep_their_current")}</p> : null}
            {save.error ? <p role="alert" className="text-sm text-destructive">{save.error instanceof Error ? save.error.message : t("apps.the_artifact_could_not_be_saved_try")}</p> : null}
          </div>
          <DialogFooter><Button type="button" variant="outline" disabled={save.isPending} onClick={() => setSaveOpen(false)}>{t("common.cancel")}</Button><Button type="submit" disabled={!name.trim() || save.isPending}>{save.isPending ? t("settings.environment.saving") : app.view.activeRevisionId ? t("common.save_changes") : t("common.save")}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </section>;
  return <ArtifactWindow title={app.view.title} artifactKey={JSON.stringify([appId, revisionId, receiptId])}>
    {renderPreview}
  </ArtifactWindow>;
}
