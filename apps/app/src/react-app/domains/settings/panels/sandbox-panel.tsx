/** @jsxImportSource react */
import { useCallback, useId, useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Folder, Lock } from "lucide-react";

import { OpenworkServerError, type OpenworkSandboxStatusResponse, type OpenworkServerClient } from "@/app/lib/openwork-server";
import { Button } from "@/components/ui/button";
import { Progress, ProgressLabel } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { t } from "@/i18n";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { sandboxEffectiveMode } from "@/react-app/kernel/sandbox-chat";
import { sandboxSettingsQuery, useSandboxSettings, useSandboxStatus, useSandboxSupport } from "@/react-app/infra/use-sandbox";
import { LayoutSectionItem, LayoutSectionItemDescription, LayoutSectionItemFootnote, LayoutSectionItemHeader, LayoutSectionItemHeaderActions, LayoutSectionItemTitle, LayoutSectionTitle } from "../settings-layout";
import { SandboxConnectors } from "./sandbox-connectors";
import { sandboxBlocker, sandboxEditableToggleUpdate, sandboxPanelState, sandboxRetryStarted, sandboxSavedChoiceMatches, sandboxStatusView, sandboxToggleUpdate, sandboxVisibleSwitches, type SandboxToggle } from "./sandbox-panel-state";
import { SandboxSupportNotice } from "./sandbox-support-notice";

import type { SettingsWorkspaceState } from "../state/workspace-discovery";

type SandboxPanelProps = {
  scope?: string;
  client: OpenworkServerClient | null;
  computerClient: OpenworkServerClient | null;
  cloudChats: boolean;
  workspaceId: string | null;
  workspaceState: SettingsWorkspaceState;
  onUpdated: () => void;
};

function SandboxSwitch({ setting, checked, note, saving, onChange }: {
  setting: "use" | "force";
  checked: boolean;
  note: "managed" | "included" | null;
  saving: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  const label = setting === "use" ? t("sandbox.use") : t("sandbox.force");
  const disabled = Boolean(note) || saving;
  return (
    <PublicPart path="settings.permissions.sandbox.preference" value={{ setting, checked, disabled, note }}>
      <LayoutSectionItem className="gap-1 border-t border-border py-2">
        <LayoutSectionItemHeader>
          <LayoutSectionItemTitle>{label}</LayoutSectionItemTitle>
          <LayoutSectionItemDescription><span id={id}>{setting === "use" ? t("sandbox.use_description") : t("sandbox.force_description")}</span></LayoutSectionItemDescription>
          <LayoutSectionItemHeaderActions>
            <Switch data-testid={`sandbox-${setting}-switch`} aria-label={label} aria-describedby={note ? `${id} ${id}-note` : id}
              checked={checked} disabled={disabled} onCheckedChange={onChange} />
          </LayoutSectionItemHeaderActions>
        </LayoutSectionItemHeader>
        {note ? (
          <LayoutSectionItemFootnote className="flex items-center gap-1.5">
            {note === "managed" ? <Lock className="size-3.5" aria-hidden="true" /> : null}
            <span id={`${id}-note`} data-testid={note === "managed" ? `sandbox-${setting}-managed` : undefined}>
              {note === "managed" ? t("sandbox.managed") : t("sandbox.included")}
            </span>
          </LayoutSectionItemFootnote>
        ) : null}
      </LayoutSectionItem>
    </PublicPart>
  );
}

function Retry({ reason, onClick, disabled, testId }: {
  reason: "settings" | "verification" | "save" | "status" | "prepare"; onClick: () => void; disabled: boolean; testId?: string;
}) {
  return <PublicPart path="settings.permissions.sandbox.retry" value={{ reason, disabled }}>
    <Button variant="link" size="sm" className="h-auto px-1" data-testid={testId} disabled={disabled} onClick={onClick}>{t("common.retry")}</Button>
  </PublicPart>;
}

export function SandboxPanel({ scope, client: workspaceClient, computerClient, cloudChats, workspaceId, workspaceState, onUpdated }: SandboxPanelProps) {
  const queryClient = useQueryClient();
  const client = workspaceState === "connected" ? workspaceClient : null;
  const connection = { client, workspaceId };
  const { settings, queryKey } = useSandboxSettings(connection);
  const { support, turnOn } = useSandboxSupport(client?.baseUrl === computerClient?.baseUrl ? computerClient : client);
  const checkingSupport = Boolean(client) && support.isPending;
  const loading = (settings.data === undefined && (workspaceState === "discovering" || (Boolean(client && workspaceId) && settings.isPending))) || checkingSupport;
  const ready = workspaceState === "connected" && Boolean(settings.data) && !checkingSupport;
  const observeStatus = settings.data?.pending === true || sandboxEffectiveMode(settings.data) !== "off";
  const { status, queryKey: statusKey } = useSandboxStatus(connection, observeStatus, 2_000);
  const settingsSaved = (reconciled: boolean) => {
    void queryClient.invalidateQueries({ queryKey, refetchType: reconciled ? "none" : "active" });
    void queryClient.invalidateQueries({ queryKey: statusKey });
    onUpdated();
  };
  const recoveryKey = [...queryKey, "reconcile"];
  const reconcile = useMutation({
    mutationFn: async (toggle: SandboxToggle) => {
      const next = await queryClient.fetchQuery({ ...sandboxSettingsQuery(connection), queryKey: recoveryKey, gcTime: 0 });
      if (next) queryClient.setQueryData(queryKey, next);
      if (!sandboxSavedChoiceMatches(next, sandboxToggleUpdate(toggle.setting, toggle.checked))) {
        throw new Error(t("sandbox.save_error"));
      }
    },
    onSuccess: () => settingsSaved(true),
  });
  const save = useMutation({
    mutationFn: async (toggle: SandboxToggle) => {
      const current = queryClient.getQueryData(queryKey);
      const update = current && sandboxEditableToggleUpdate(current, toggle);
      if (!client || !workspaceId || !update) return null;
      return client.setSandboxSettings(workspaceId, update);
    },
    onMutate: async () => {
      await Promise.all([
        queryClient.cancelQueries({ queryKey, exact: true }),
        queryClient.cancelQueries({ queryKey: recoveryKey, exact: true }),
      ]);
    },
    onError: (error, toggle) => {
      if (error instanceof OpenworkServerError) void queryClient.invalidateQueries({ queryKey });
      else reconcile.mutate(toggle);
    },
    onSuccess: (next) => {
      if (!next) return;
      queryClient.setQueryData(queryKey, next);
      settingsSaved(false);
    },
  });
  const saveToggle = (toggle: SandboxToggle) => {
    if (!settings.data || !sandboxEditableToggleUpdate(settings.data, toggle)) return;
    reconcile.reset();
    save.mutate(toggle);
  };
  const prepare = useMutation({
    mutationFn: () => {
      if (!client || !workspaceId) throw new Error(t("context_panel.no_server_workspace"));
      return client.prepareSandbox(workspaceId);
    },
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: statusKey });
      queryClient.setQueryData<OpenworkSandboxStatusResponse | null>(statusKey, sandboxRetryStarted);
    },
    onSuccess: (next) => queryClient.setQueryData(statusKey, next),
    onError: () => { void queryClient.invalidateQueries({ queryKey: statusKey }); },
  });
  const optimistic = save.isPending ? sandboxToggleUpdate(save.variables.setting, save.variables.checked) : undefined;
  const row = settings.data && !checkingSupport ? sandboxPanelState(settings.data, optimistic) : null;
  const blocker = sandboxBlocker(support.data);
  const visible = row ? sandboxVisibleSwitches(row, blocker !== null) : null;
  const failedToggle = reconcile.isError ? reconcile.variables : save.isError && save.error instanceof OpenworkServerError ? save.variables : null;
  const marked = useRef(false);
  const markReady = useCallback((element: HTMLElement | null) => {
    if (!element || !ready || marked.current) return;
    marked.current = true;
    performance.mark("openwork:permissions:sandbox-ready");
  }, [ready]);

  const saving = (setting: SandboxToggle["setting"]) => save.isPending || (reconcile.isPending && reconcile.variables.setting === setting);
  const view = sandboxStatusView(status.data, observeStatus && Boolean(row?.use) && !blocker);
  const canRetry = view.kind === "unsupported" ? support.data?.state === "ready" : view.kind === "failed" && view.retry;
  return (
    <PublicPart path="settings.permissions.sandbox" value={{ ready }}>
      <section ref={markReady} data-testid="sandbox-panel" data-ready={ready ? "true" : undefined} className="flex flex-col gap-2">
        <PublicPart path="settings.permissions.sandbox.heading" value={{ label: t("sandbox.title") }}>
          {({ label }) => <LayoutSectionTitle>{label}</LayoutSectionTitle>}
        </PublicPart>
        {scope ? <LayoutSectionItemFootnote>{scope}</LayoutSectionItemFootnote> : null}
        {loading ? <PublicPart path="settings.permissions.sandbox.loading" value={{}}>
          <div aria-hidden="true" className="flex flex-col gap-2"><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /></div>
        </PublicPart> : null}
        {settings.isError ? <LayoutSectionItemFootnote>{t("sandbox.settings_error")} <Retry reason="settings" onClick={() => void settings.refetch()} disabled={settings.isFetching} /></LayoutSectionItemFootnote> : null}
        {row ? <>
          {blocker ? <SandboxSupportNotice support={blocker} cloud={cloudChats} starting={turnOn.isPending} failed={turnOn.isError} onTurnOn={() => turnOn.mutate()} /> : null}
          {visible?.use ? <SandboxSwitch setting="use" checked={row.use} note={row.useNote} saving={saving("use")} onChange={(checked) => saveToggle({ setting: "use", checked })} /> : null}
          {visible?.force ? <SandboxSwitch setting="force" checked={row.force} note={row.forceNote} saving={saving("force")} onChange={(checked) => saveToggle({ setting: "force", checked })} /> : null}
          <SandboxConnectors client={client} workspaceId={workspaceId} enabled={row.force} />
          {row.pending ? <PublicPart path="settings.permissions.sandbox.pending" value={{ sandbox: row.pending === "sandbox" }}>
            <LayoutSectionItemFootnote><span role="status" data-testid="sandbox-pending">{t("sandbox.pending")} {row.pending === "sandbox" ? t("sandbox.pending_sandbox") : t("sandbox.pending_computer")}</span></LayoutSectionItemFootnote>
          </PublicPart> : null}
          {row.verification === "checking" || row.verification === "unavailable" ? (
            <PublicPart path="settings.permissions.sandbox.verification" value={{ unavailable: row.verification === "unavailable" }}>
              {row.verification === "checking"
                ? <LayoutSectionItemFootnote>{t("sandbox.checking")}</LayoutSectionItemFootnote>
                : <LayoutSectionItemFootnote>{t("sandbox.verification_unavailable")} <Retry reason="verification" onClick={() => void settings.refetch()} disabled={settings.isFetching} /></LayoutSectionItemFootnote>}
            </PublicPart>
          ) : null}
          {failedToggle ? <LayoutSectionItemFootnote className="text-destructive">{t("sandbox.save_error")} <Retry reason="save" onClick={() => saveToggle(failedToggle)} disabled={Boolean(settings.data && !sandboxEditableToggleUpdate(settings.data, failedToggle))} /></LayoutSectionItemFootnote> : null}
        </> : null}
        <div data-testid="sandbox-status" className="flex flex-col gap-2" aria-live="polite">
          {observeStatus && status.isError ? <LayoutSectionItemFootnote>{t("sandbox.status_error")} <Retry reason="status" onClick={() => void status.refetch()} disabled={status.isFetching} /></LayoutSectionItemFootnote> : null}
          {observeStatus && row?.use && !blocker && status.isPending ? <Skeleton className="h-12 w-full" /> : null}
          {view.kind === "progress" ? <>
            {view.steps.map((step) => (
              <PublicPart key={step.id} path="settings.permissions.sandbox.step" value={{ step: step.id, state: step.state }}>
                <Progress data-testid={`sandbox-step-${step.id}`} data-state={step.state} value={step.value} className={step.value === null ? "gap-1 [&_[data-slot=progress-indicator]]:w-1/4 [&_[data-slot=progress-indicator]]:bg-muted-foreground/30" : "gap-1"}>
                  <ProgressLabel className={step.state === "active" ? "text-foreground" : "text-muted-foreground"}>{step.label}</ProgressLabel>
                </Progress>
              </PublicPart>
            ))}
            {view.estimate ? <LayoutSectionItemFootnote>{view.estimate}</LayoutSectionItemFootnote> : null}
            <LayoutSectionItemFootnote>{t("sandbox.background")}</LayoutSectionItemFootnote>
          </> : null}
          {view.kind === "ready" ? <>
            <PublicPart path="settings.permissions.sandbox.ready" value={{}}>
              <span className="text-sm font-medium" data-testid="sandbox-ready">{t("sandbox.ready")}</span>
            </PublicPart>
            <ul className="divide-y divide-border">
              {view.folders.filter((folder) => !scope || folder.kind !== "workspace").map((folder) => (
                <li key={folder.path} data-testid="sandbox-folder" className="flex min-h-10 items-center gap-2 py-2 text-xs">
                  <PublicPart path="settings.permissions.sandbox.folder" value={{ workspace: folder.kind === "workspace", writable: folder.access === "rw" }}>
                    <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground" title={folder.path}>{folder.path}</span>
                    {folder.kind === "workspace" ? <span className="text-muted-foreground">{t("context_panel.workspace_root_badge")}</span> : null}
                    <span>{folder.access === "rw" ? t("sandbox.can_edit") : t("sandbox.view_only")}</span>
                  </PublicPart>
                </li>
              ))}
            </ul>
          </> : null}
          {view.kind === "failed" || view.kind === "unsupported" ? (
            <PublicPart path="settings.permissions.sandbox.failure" value={{ unsupported: view.kind === "unsupported" }}>
              <div data-testid="sandbox-error" className={view.kind === "failed" ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>
                {view.error?.message ?? t("sandbox.status_error")} {view.error?.action}
                {canRetry ? <Retry reason="prepare" testId="sandbox-retry" onClick={() => prepare.mutate()} disabled={prepare.isPending} /> : null}
              </div>
            </PublicPart>
          ) : null}
          {prepare.isError ? <LayoutSectionItemFootnote>{t("sandbox.retry_error")}</LayoutSectionItemFootnote> : null}
        </div>
      </section>
    </PublicPart>
  );
}
