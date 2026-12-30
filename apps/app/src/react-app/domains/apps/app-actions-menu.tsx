import { useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { PublicPart, useLayoutProtection } from "@openwork/ui/modules";
import { Ellipsis, Play, Sparkles, Trash2, Minus, ExternalLink, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { isLiveGeneratedApp } from "./live-generated-app-model";
import { useAppsClient, dashboardManagementReason } from "./use-apps";
import type { SavedAppDetail } from "@openwork/types/workflows";

export function getAppUpdatePrompt(app?: SavedAppDetail): string | undefined {
  if (!app?.canManage || (!isLiveGeneratedApp(app.view) && (!app.previewNotice || (app.html && app.payload && app.revision)))) return undefined;
  return `Update my existing saved artifact “${app.view.title}” (artifactViewId: ${app.view.id}, configObjectId: ${app.view.configObjectId}). Read its existing source with read_artifact_view before editing. Adapt the artifact to the latest workflow output for this configObjectId. Preserve the existing artifactViewId and configObjectId when saving the revised draft with save_artifact_view; do not recreate the artifact or workflow. Show a draft preview for me to review and explicitly choose Save. Do not autoactivate the draft or change the active revision without my explicit Save.`;
}

export function AppActionsMenu({ appId, title, canManage: appCanManage, canDelete, onDeleted, onRun, onEdit, onUpdate, onRemove, busy, onOpen, onRefresh, refreshing, badge }: {
  onOpen?: () => void;
  onRefresh?: () => void;
  refreshing?: boolean;
  badge?: ReactNode;
  appId: string;
  title: string;
  canManage: boolean;
  canDelete: boolean;
  onDeleted?: () => void;
  onRun?: () => void;
  onEdit?: () => void;
  onUpdate?: () => void;
  onRemove?: () => void;
  busy?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { client, orgId, scope, canManage: canAdmin } = useAppsClient();
  const canManage = canAdmin && appCanManage;
  const cache = useQueryClient();
  const deletion = useMutation({
    mutationFn: async () => {
      if (!canManage || !canDelete) throw new Error(dashboardManagementReason);
      if (!client || !orgId) throw new Error("Sign in to delete this artifact.");
      await client.deleteApp(orgId, appId);
    },
    onSuccess: async () => {
      setOpen(false);
      onDeleted?.();
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["saved-apps", ...scope] }),
        cache.invalidateQueries({ queryKey: ["app-preview", ...scope, appId] }),
      ]);
    },
  });
  const hasActions = Boolean(onOpen || onRefresh || onRun || (canManage && (onEdit || onUpdate || onRemove)));
  const showDelete = canManage && canDelete;
  useLayoutProtection(showDelete && open);
  if (!hasActions && !showDelete) return null;
  return <>
    <DropdownMenu>
      <PublicPart path="catalog.options" value={{ Icon: Ellipsis, disabled: Boolean(busy) }}>
        {({ Icon }) => <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" className={cn("shrink-0 text-muted-foreground", onOpen && "bg-background/90")} aria-label={`Artifact options for ${title}`} disabled={busy}><Icon className="size-4" /></Button>} />}
      </PublicPart>
      <DropdownMenuContent align="end" className="w-64 min-w-0 max-w-[calc(100vw-2rem)]">
        {hasActions ? <DropdownMenuGroup>
          {badge ? <DropdownMenuLabel><span className="block">{title}</span>{badge}</DropdownMenuLabel> : null}
          {onOpen ? <PublicPart path="catalog.options.open" value={{ Icon: ExternalLink, label: "Open artifact" }}>
            {({ Icon, label }) => <DropdownMenuItem onClick={onOpen} aria-label={`Open ${title}`}><Icon />{label}</DropdownMenuItem>}
          </PublicPart> : null}
          {onRefresh ? <PublicPart path="catalog.options.refresh" value={{ Icon: RefreshCw, label: "Refresh", disabled: Boolean(refreshing) }}>
            {({ Icon, label }) => <DropdownMenuItem onClick={onRefresh} disabled={refreshing} aria-label={`Refresh ${title}`}><Icon />{label}</DropdownMenuItem>}
          </PublicPart> : null}
          {onRun ? <PublicPart path="catalog.options.run" value={{ Icon: Play }}>
            {({ Icon }) => <DropdownMenuItem onClick={onRun}><Icon />Run again</DropdownMenuItem>}
          </PublicPart> : null}
          {canManage && onEdit ? <PublicPart path="catalog.options.edit" value={{ Icon: Sparkles, label: "Ask for changes" }}>
            {({ Icon, label }) => <DropdownMenuItem onClick={onEdit}><Icon />{label}</DropdownMenuItem>}
          </PublicPart> : null}
          {canManage && onUpdate ? <PublicPart path="catalog.options.update" value={{ Icon: Sparkles, label: "Update artifact", disabled: Boolean(busy) }}>
            {({ Icon, label }) => <DropdownMenuItem onClick={onUpdate} disabled={busy}><Icon />{label}</DropdownMenuItem>}
          </PublicPart> : null}
          {canManage && onRemove ? <PublicPart path="catalog.options.remove" value={{ Icon: Minus, label: "Remove from dashboard" }}>
            {({ Icon, label }) => <DropdownMenuItem onClick={onRemove} aria-label={`Remove ${title} from dashboard`}><Icon />{label}</DropdownMenuItem>}
          </PublicPart> : null}
        </DropdownMenuGroup> : null}
        {hasActions && showDelete ? <DropdownMenuSeparator /> : null}
        {showDelete ? <DropdownMenuGroup>
          <PublicPart path="catalog.options.delete" value={{ Icon: Trash2 }}>
            {({ Icon }) => <DropdownMenuItem variant="destructive" aria-label={`Delete ${title}`} onClick={() => { deletion.reset(); setOpen(true); }}><Icon />Delete artifact</DropdownMenuItem>}
          </PublicPart>
        </DropdownMenuGroup> : null}
      </DropdownMenuContent>
    </DropdownMenu>
    <Dialog open={showDelete && open} onOpenChange={(next) => { if (!deletion.isPending) setOpen(next); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete “{title}”?</DialogTitle>
          <DialogDescription>This removes the saved artifact from everyone’s dashboards and the artifact list. Past results stay available.</DialogDescription>
        </DialogHeader>
        {deletion.error ? <p role="alert" className="text-sm text-destructive">{deletion.error.message}</p> : null}
        <DialogFooter>
          <PublicPart path="catalog.options.delete.cancel" value={{ label: "Cancel", disabled: deletion.isPending }}>
            {({ label }) => <Button variant="outline" disabled={deletion.isPending} onClick={() => setOpen(false)}>{label}</Button>}
          </PublicPart>
          <PublicPart path="catalog.options.delete.confirm" value={{ disabled: deletion.isPending }}>
            <Button variant="destructive" disabled={deletion.isPending} onClick={() => deletion.mutate()}>{deletion.isPending ? "Deleting…" : "Delete artifact"}</Button>
          </PublicPart>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
