/** @jsxImportSource react */
import { useCallback, useEffect, useEffectEvent, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleCheck, CircleDashed, LoaderCircle, Lock, Monitor, MonitorCheck, MonitorCog, MonitorOff, MonitorX, type LucideIcon } from "lucide-react";
import type { ComputerPermission, ComputerStatus, DesktopCommandResult, PrivateValueSwitch } from "@openwork/types/desktop-ipc";
import { denSessionUpdatedEvent, denSettingsChangedEvent } from "@/app/lib/den-session-events";
import { readGatewayUsageScope, subscribeGatewayUsageScope } from "@/app/lib/gateway-usage-scope";

import { desktopBridge } from "@/app/lib/desktop";
import { t } from "@/i18n";
import type { FileSendGrants, OpenworkServerClient } from "@/app/lib/openwork-server";
import { isElectronRuntime, isMacPlatform } from "@/app/utils";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import {
  LayoutSection,
  LayoutSectionItemDescription,
  LayoutSectionItemFootnote,
  LayoutSectionItemTitle,
  LayoutSectionTitle,
  LayoutStack,
} from "../settings-layout";
import { SettingsInset } from "../settings-section";
import { PrivateValueActivityRow, PrivateValueAsk, PrivateValueSecretRow } from "./private-values-settings";

type Busy = "choose" | "reset" | ComputerPermission | null;
type SummaryState = ComputerStatus["readiness"] | "checking" | "off";

const PERMISSIONS: Array<{ id: ComputerPermission; titleKey: string; purposeKey: string }> = [
  { id: "accessibility", titleKey: "settings.computer.accessibility", purposeKey: "settings.computer.accessibility_purpose" },
  { id: "screenRecording", titleKey: "settings.computer.screen_recording", purposeKey: "settings.computer.screen_recording_purpose" },
];
const STUCK_AFTER_MS = 15_000;

const SUMMARY: Record<SummaryState, { icon: LucideIcon; labelKey: string; tile: string }> = {
  ready: { icon: MonitorCheck, labelKey: "settings.computer.ready", tile: "bg-green-3 text-green-11" },
  "setup-required": { icon: MonitorCog, labelKey: "settings.computer.setup_needed", tile: "bg-amber-3 text-amber-11" },
  unsupported: { icon: MonitorOff, labelKey: "settings.computer.not_supported", tile: "bg-muted text-muted-foreground" },
  unavailable: { icon: MonitorX, labelKey: "settings.computer.unavailable", tile: "bg-muted text-muted-foreground" },
  checking: { icon: Monitor, labelKey: "settings.computer.checking", tile: "bg-muted text-muted-foreground" },
  off: { icon: Lock, labelKey: "settings.computer.not_turned_on", tile: "bg-muted text-muted-foreground" },
};

const COMPUTER_DETAIL_KEYS: Record<string, string> = {
  "This Mac requires macOS 14 or later for Computer Use.": "settings.computer.requires_macos_14",
  "The Computer Use helper is missing from this OpenWork build. Rebuild or reinstall OpenWork.": "settings.computer.helper_missing",
  "OpenWork could not set up the Computer Use helper on this Mac. Free up disk space or reinstall OpenWork.": "settings.computer.helper_setup_failed",
  "The Computer Use permission check stalled and its termination could not be confirmed.": "settings.computer.permission_check_stalled",
  "The Computer Use permission check timed out.": "settings.computer.permission_check_timeout",
  "The Computer Use helper protocol is incompatible. Rebuild or reinstall OpenWork.": "settings.computer.helper_incompatible",
  "Computer Use is not supported on this Mac.": "settings.computer.unsupported_mac",
  "Computer Use is ready. Allow this chat to use supported apps for its task. Sensitive actions still require your authorization.": "settings.computer.ready_detail",
  "The Computer Use helper could not report a valid permission status. Rebuild or reinstall OpenWork.": "settings.computer.invalid_permission_status",
};

function computerDetailLabel(detail: string | undefined) {
  if (!detail) return detail;
  const key = COMPUTER_DETAIL_KEYS[detail];
  return key ? t(key) : detail;
}

const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);

export function ComputerUseView() {
  const enabled = isElectronRuntime();
  return <ComputerUseSettings enabled={enabled} />;
}

export function ComputerUseSettings({ enabled }: { enabled: boolean }) {
  const [status, setStatus] = useState<ComputerStatus | null>(null);
  const [readError, setReadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState<Busy>(null);
  const [opened, setOpened] = useState<Partial<Record<ComputerPermission, number>>>({});
  const [now, setNow] = useState(Date.now);
  const generation = useRef(0);
  const reading = useRef(false);
  const changing = useRef(false);

  async function refresh() {
    if (reading.current || changing.current) return;
    reading.current = true;
    const current = generation.current;
    try {
      const next = await desktopBridge.computerStatus();
      if (current !== generation.current) return;
      setStatus(next);
      setReadError("");
    } catch (cause) {
      if (current === generation.current) setReadError(message(cause));
    } finally {
      reading.current = false;
    }
  }
  const readLatest = useEffectEvent(refresh);
  useEffect(() => {
    if (!enabled) return;
    void readLatest();
    const update = () => { if (document.visibilityState === "visible") void readLatest(); };
    const timer = window.setInterval(update, 1_500);
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      generation.current++;
      window.clearInterval(timer);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
      void desktopBridge.computerDismissSetup().catch(() => {});
    };
  }, [enabled]);

  const granted = status?.readiness === "ready";
  useEffect(() => {
    if (!Object.keys(opened).length || granted) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [opened, granted]);

  async function act(action: Exclude<Busy, null>, run: () => Promise<ComputerStatus | unknown>) {
    if (changing.current) return;
    changing.current = true;
    const current = ++generation.current;
    setBusy(action);
    setActionError("");
    try {
      const next = await run();
      if (action === "choose" && current === generation.current) setStatus(next as ComputerStatus);
    } catch (cause) {
      if (current === generation.current) setActionError(message(cause));
    } finally {
      changing.current = false;
      if (current === generation.current) {
        setBusy(null);
        void refresh();
      }
    }
  }

  const openPermission = (permission: ComputerPermission) => {
    setOpened((current) => ({ ...current, [permission]: Date.now() }));
    void act(permission, () => desktopBridge.computerSetup(permission));
  };

  if (!enabled) {
    return (
      <LayoutStack>
        <Summary state="off" detail={t("settings.computer.off_detail")} />
      </LayoutStack>
    );
  }

  const targets = (status?.targets ?? []).map((target) =>
    target.placement === "local" && target.label === "This computer"
      ? { ...target, label: t("settings.computer.this_computer") }
      : target,
  );
  const computer = targets.find((target) => target.id === status?.targetId)?.label ?? t("settings.computer.this_computer");
  const entry = status?.entry.name ?? "OpenWork";
  const verified = readError ? undefined : status?.permissions;
  const missing = PERMISSIONS.filter((permission) => verified?.[permission.id] !== true);
  const nextPermission = missing[0]?.id;
  const showPermissions = status?.placement === "local" && isMacPlatform() && !["unsupported", "unavailable"].includes(status.readiness);
  const helper = <span className="font-medium text-foreground" data-testid="settings-computer-entry">{entry}</span>;
  const state: SummaryState = readError ? "unavailable" : status?.readiness ?? "checking";
  const detail = readError ? t("settings.computer.check_failed", { detail: readError })
    : !status ? undefined
      : status.readiness === "ready" ? (status.placement === "local"
        ? t("settings.computer.ready_every_chat_local")
        : t("settings.computer.ready_every_chat", { computer }))
        : showPermissions && status.readiness === "setup-required" ? (missing.length === 1 ? t("settings.computer.turn_on_one", { permission: t(missing[0].titleKey) }) : t("settings.computer.turn_on_both"))
          : computerDetailLabel(status.detail);

  return (
    <LayoutStack>
      <Summary state={state} detail={detail} error={actionError}>
        {targets.length > 1 ? (
          <Select
            value={status?.targetId}
            items={targets.map((target) => ({ value: target.id, label: target.label }))}
            disabled={busy !== null}
            onValueChange={(value) => {
              if (value && value !== status?.targetId) void act("choose", () => desktopBridge.computerChoose(value));
            }}
          >
            <SelectTrigger className="w-44" aria-label={t("settings.computer.computer")} data-testid="settings-computer-target">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {targets.map((target) => <SelectItem key={target.id} value={target.id}>{target.label}</SelectItem>)}
              </SelectGroup>
            </SelectContent>
          </Select>
        ) : status ? <span className="text-sm text-muted-foreground">{computer}</span> : null}
      </Summary>

      {showPermissions ? (
        <LayoutSection>
          <Group
            title={t("settings.computer.macos_permissions")}
            count={verified ? t("settings.computer.permissions_count", { count: PERMISSIONS.length - missing.length, total: PERMISSIONS.length }) : undefined}
            footnote={missing.length
              ? <>{t("settings.computer.permissions_missing_before")} {helper} {t("settings.computer.permissions_missing_after")} {t("settings.computer.seen")}</>
              : <>{t("settings.computer.permissions_present_before")} {helper} {t("settings.computer.permissions_present_after")} {t("settings.computer.seen")}</>}
          >
            {PERMISSIONS.map((permission) => {
              const on = verified?.[permission.id] === true;
              const openedAt = opened[permission.id];
              const waiting = !on && openedAt !== undefined;
              const stuck = waiting && now - openedAt > STUCK_AFTER_MS;
              return (
                <Row key={permission.id} data-testid={`settings-computer-permission-${permission.id}`} data-state={on ? "done" : waiting ? "waiting" : "todo"}>
                  <span className="flex h-5 shrink-0 items-center" aria-hidden>
                    {on ? <CircleCheck className="size-4 text-green-11" />
                      : waiting ? <LoaderCircle className="size-4 animate-spin text-amber-11 motion-reduce:animate-none" />
                        : <CircleDashed className="size-4 text-muted-foreground" />}
                  </span>
                  <RowText>
                    <LayoutSectionItemTitle>{t(permission.titleKey)}</LayoutSectionItemTitle>
                    <LayoutSectionItemDescription>{t(permission.purposeKey)}</LayoutSectionItemDescription>
                    {stuck ? (status?.entry.ours
                      ? <div className="-ml-3 pt-1"><Button size="sm" variant="ghost" disabled={busy !== null} aria-busy={busy === "reset"} data-testid={`settings-computer-reset-${permission.id}`} onClick={() => void act("reset", () => desktopBridge.computerResetPermission(permission.id))}>{t("settings.computer.reset_and_ask")}</Button></div>
                      : <LayoutSectionItemFootnote className="pt-1">{t("settings.computer.remove_entry", { entry })}</LayoutSectionItemFootnote>) : null}
                  </RowText>
                  <div className="ml-auto flex shrink-0 items-center gap-3 self-center">
                    <span className={cn("text-sm", on ? "text-muted-foreground" : waiting ? "text-amber-11" : "sr-only")}>
                      {on ? t("settings.computer.on") : waiting ? t("settings.computer.waiting_macos") : t("settings.computer.off")}
                    </span>
                    {!on ? (
                      <Button size="sm" variant={nextPermission === permission.id ? "default" : "outline"} disabled={busy !== null || !verified} aria-busy={busy === permission.id} onClick={() => openPermission(permission.id)}>
                        {t("settings.computer.open_permission", { permission: t(permission.titleKey) })}
                      </Button>
                    ) : null}
                  </div>
                </Row>
              );
            })}
          </Group>
        </LayoutSection>
      ) : null}
    </LayoutStack>
  );
}

function Summary({ state, detail, error, children }: { state: SummaryState; detail?: string; error?: string; children?: ReactNode }) {
  const { icon: Icon, labelKey, tile } = SUMMARY[state];
  const label = t(labelKey);
  return (
    <SettingsInset className="flex items-center gap-4 border-border">
      <div aria-hidden className={cn("flex size-10 shrink-0 items-center justify-center rounded-lg", tile)}>
        <Icon className="size-5" />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div
          role="status"
          data-testid={state === "off" ? undefined : "settings-computer-status"}
          data-state={state}
          className="text-sm font-medium text-foreground"
        >
          {state === "checking" ? <><span className="sr-only">{label}</span><Skeleton className="my-1 h-3 w-16 rounded-sm motion-reduce:animate-none" /></> : label}
        </div>
        {detail ? <p className="text-sm text-muted-foreground">{detail}</p>
          : state === "checking" ? <Skeleton className="my-1 h-3 w-72 max-w-full rounded-sm motion-reduce:animate-none" /> : null}
        {error ? <p role="alert" className="text-sm text-red-11">{error}</p> : null}
      </div>
      {children}
    </SettingsInset>
  );
}

function Group({ title, count, footnote, children }: { title: string; count?: string; footnote?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <LayoutSectionTitle>{title}</LayoutSectionTitle>
        {count ? <span className="text-sm tabular-nums text-muted-foreground">{count}</span> : null}
      </div>
      <ul className="flex flex-col divide-y divide-border border-y border-border">{children}</ul>
      {footnote ? <LayoutSectionItemFootnote>{footnote}</LayoutSectionItemFootnote> : null}
    </div>
  );
}

function Row({ className, ...props }: ComponentProps<"li">) {
  return <li className={cn("flex min-h-12 flex-wrap items-start gap-x-3 gap-y-2 py-3", className)} {...props} />;
}

function RowText({ children }: { children: ReactNode }) {
  return <div className="flex min-w-0 flex-1 basis-64 flex-col gap-0.5">{children}</div>;
}

export type FileSendGrantsClient = Pick<OpenworkServerClient, "listFileSendGrants" | "removeFileSendGrant">;

const FILE_SEND_KINDS: Record<string, string> = {
  drive_upload_file: "settings.computer.drive_upload",
  drive_push_file: "settings.computer.drive_push",
  gmail_create_draft_with_attachments: "settings.computer.gmail_attach",
  outlook_create_draft_with_attachments: "settings.computer.outlook_attach",
};

export function RememberedFileSends({ client }: { client?: FileSendGrantsClient | null }) {
  const [state, setState] = useState<FileSendGrants | null>(null);
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const generation = useRef(0);

  async function refresh() {
    const current = ++generation.current;
    setError("");
    if (!client) { setState(null); return; }
    try {
      const next = await client.listFileSendGrants();
      if (current === generation.current) setState(next);
    } catch (cause) {
      if (current === generation.current) { setState(null); setError(t("settings.computer.file_sends_check_failed", { detail: message(cause) })); }
    }
  }
  const readLatest = useEffectEvent(refresh);
  useEffect(() => {
    void readLatest();
    const focus = () => { if (document.visibilityState === "visible") void readLatest(); };
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", focus);
    window.addEventListener(denSessionUpdatedEvent, focus);
    window.addEventListener(denSettingsChangedEvent, focus);
    return () => {
      generation.current++;
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", focus);
      window.removeEventListener(denSessionUpdatedEvent, focus);
      window.removeEventListener(denSettingsChangedEvent, focus);
    };
  }, [client]);

  async function remove(id: string) {
    if (removing || !client) return;
    const current = ++generation.current;
    setRemoving(id);
    setError("");
    try {
      const next = await client.removeFileSendGrant(id);
      if (current === generation.current) setState(next);
    } catch (cause) {
      if (current === generation.current) setError(t("settings.computer.remove_permission_failed", { detail: message(cause) }));
    } finally {
      setRemoving(null);
    }
  }

  const grants = state?.enabled ? state.grants : [];
  if (!grants.length && !error) return null;
  return (
    <LayoutSection id="always-allowed-file-sends">
      <Group title={t("settings.computer.always_allowed_sends")} count={grants.length ? `${grants.length}` : undefined}>
        {grants.map((grant) => {
          const kind = FILE_SEND_KINDS[grant.kind] ? t(FILE_SEND_KINDS[grant.kind]) : grant.kind;
          return (
            <Row key={grant.id} className="items-center">
              <RowText>
                <LayoutSectionItemTitle className="flex-wrap gap-x-3">{kind}</LayoutSectionItemTitle>
                <LayoutSectionItemDescription className="break-all text-xs">
                  {t("settings.computer.files_in")} <span dir="ltr" className="font-mono">{grant.directory}</span>, {t("settings.computer.with")} {grant.account === "source" ? t("settings.computer.source_account") : <span dir="ltr" className="font-mono">{grant.account}</span>}
                </LayoutSectionItemDescription>
              </RowText>
              <Button size="sm" variant="outline" className="ml-auto shrink-0" disabled={removing !== null} aria-busy={removing === grant.id} aria-label={t("settings.computer.remove_kind_from", { kind, directory: grant.directory })} onClick={() => void remove(grant.id)}>{t("settings.computer.remove")}</Button>
            </Row>
          );
        })}
        {error ? (
          <Row className="items-center">
            <div role="alert" className="min-w-0 flex-1 basis-64 text-sm text-red-11">{error}</div>
            <Button size="sm" variant="outline" className="ml-auto shrink-0" onClick={() => void refresh()}>{t("settings.devices.try_again")}</Button>
          </Row>
        ) : null}
      </Group>
    </LayoutSection>
  );
}

export function RememberedFileSharing() {
  const [state, setState] = useState<DesktopCommandResult<"computerListFileGrants"> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const generation = useRef(0);

  async function refresh(clearIdentity = false) {
    const current = ++generation.current;
    setState((previous) => clearIdentity ? null : previous ? { enabled: previous.enabled, grants: [] } : null);
    setLoading(true);
    setError("");
    try {
      const next = await desktopBridge.computerListFileGrants();
      if (current === generation.current) setState(next);
    } catch (cause) {
      if (current === generation.current) setError(t("settings.computer.file_sharing_check_failed", { detail: message(cause) }));
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }
  const readLatest = useEffectEvent(refresh);
  useEffect(() => {
    if (!isElectronRuntime()) return;
    void readLatest(true);
    const focus = () => { if (document.visibilityState === "visible") void readLatest(); };
    const identity = () => { void readLatest(true); };
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", focus);
    window.addEventListener(denSessionUpdatedEvent, identity);
    window.addEventListener(denSettingsChangedEvent, identity);
    return () => {
      generation.current++;
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", focus);
      window.removeEventListener(denSessionUpdatedEvent, identity);
      window.removeEventListener(denSettingsChangedEvent, identity);
    };
  }, []);

  async function remove(id: string) {
    if (removing) return;
    const current = generation.current;
    setRemoving(id);
    setError("");
    try {
      const result = await desktopBridge.computerRemoveFileGrant(id);
      if (!result.ok) throw new Error(t("settings.computer.permission_not_removed"));
      if (current === generation.current) await refresh();
    } catch (cause) {
      if (current === generation.current) setError(t("settings.computer.remove_permission_failed", { detail: message(cause) }));
    } finally {
      setRemoving(null);
    }
  }

  if (!state?.enabled && !error) return null;
  const grants = state?.grants ?? [];
  return (
    <LayoutSection id="remembered-file-sharing">
      <Group
        title={t("settings.computer.remembered_sharing")}
        count={!loading && grants.length ? t("settings.computer.folder_count", { count: grants.length }) : undefined}
      >
        {loading ? (
          <Row aria-label={t("settings.computer.checking_remembered_sharing")} className="items-center">
            <RowText>
              <Skeleton className="my-1 h-3 w-48 rounded-sm motion-reduce:animate-none" />
              <Skeleton className="my-1 h-3 w-72 max-w-full rounded-sm motion-reduce:animate-none" />
            </RowText>
            <Skeleton className="ml-auto h-8 w-18 shrink-0 rounded-xl motion-reduce:animate-none" />
          </Row>
        ) : grants.map((grant) => (
          <Row key={grant.id} className="items-center">
            <RowText>
              <LayoutSectionItemTitle className="flex-wrap gap-x-3 break-all">
                <span dir="ltr" className="font-mono">{grant.origin}</span>
                {grant.blocked ? <span role="status" className="inline-flex items-center gap-1 text-xs font-normal text-muted-foreground"><Lock aria-hidden className="size-3" />{t("settings.computer.blocked_by_org")}</span> : null}
              </LayoutSectionItemTitle>
              <LayoutSectionItemDescription className="break-all font-mono text-xs"><span dir="ltr">{grant.folder}</span></LayoutSectionItemDescription>
            </RowText>
            <Button size="sm" variant="outline" className="ml-auto shrink-0" disabled={removing !== null} aria-busy={removing === grant.id} aria-label={t("settings.computer.remove_sharing", { origin: grant.origin, folder: grant.folder })} onClick={() => void remove(grant.id)}>{t("settings.computer.remove")}</Button>
          </Row>
        ))}
        {!loading && !error && state?.enabled && !grants.length ? (
          <Row className="items-center">
            <LayoutSectionItemDescription>{t("settings.computer.no_folders_shared")}</LayoutSectionItemDescription>
          </Row>
        ) : null}
        {error ? (
          <Row className="items-center">
            <div role="alert" className="min-w-0 flex-1 basis-64 text-sm text-red-11">{error}</div>
            <Button size="sm" variant="outline" className="ml-auto shrink-0" onClick={() => void refresh()}>{t("settings.devices.try_again")}</Button>
          </Row>
        ) : null}
      </Group>
    </LayoutSection>
  );
}

const PRIVATE_VALUES_REFRESH_MS = 15_000;

const PRIVATE_VALUE_SWITCHES: Array<{ name: PrivateValueSwitch; titleKey: string; descriptionKey: string }> = [
  { name: "commands", titleKey: "settings.computer.values_commands", descriptionKey: "settings.computer.values_commands_description" },
  { name: "paste", titleKey: "settings.computer.values_paste", descriptionKey: "settings.computer.values_paste_description" },
  { name: "keep", titleKey: "settings.computer.values_keep", descriptionKey: "settings.computer.values_keep_description" },
];

function OrganizationSet({ children = t("settings.computer.set_by_org") }: { children?: ReactNode }) {
  return <span role="status" className="inline-flex items-center gap-1 text-xs font-normal text-muted-foreground"><Lock aria-hidden className="size-3" />{children}</span>;
}

export function PrivateValues() {
  const client = useQueryClient();
  const subscribe = useCallback((notify: () => void) => {
    const stopScope = subscribeGatewayUsageScope(notify);
    const stopValues = window.__OPENWORK_ELECTRON__?.computer?.onPrivateValues?.(() => { void client.invalidateQueries({ queryKey: ["private-values"] }); });
    return () => { stopScope(); stopValues?.(); };
  }, [client]);
  const identity = useSyncExternalStore(subscribe, () => readGatewayUsageScope().generation);
  const listed = useQuery({
    queryKey: ["private-values", identity],
    queryFn: () => desktopBridge.computerListPrivateValues(),
    enabled: isElectronRuntime(),
    gcTime: 0,
    retry: false,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    refetchInterval: PRIVATE_VALUES_REFRESH_MS,
  });
  const [failed, setFailed] = useState("");
  const [changing, setChanging] = useState<string | null>(null);
  const state = listed.data;
  const error = failed || (listed.error ? t("settings.computer.private_values_check_failed", { detail: message(listed.error) }) : "");

  async function refresh() {
    setFailed("");
    await listed.refetch();
  }

  async function change(id: string, problem: string, action: () => Promise<{ ok: boolean }>) {
    if (changing) return;
    setChanging(id);
    setFailed("");
    try {
      if (!(await action()).ok) throw new Error(t("settings.computer.nothing_changed"));
      await listed.refetch();
    } catch (cause) {
      setFailed(`${problem} ${t("settings.computer.try_again_detail", { detail: message(cause) })}`);
    } finally {
      setChanging(null);
    }
  }

  if (!state?.enabled) return null;
  const { ask, organization, switches, secrets, activity } = state;
  const locked: Record<PrivateValueSwitch, boolean> = {
    commands: organization.commands === "blocked",
    paste: organization.paste === "blocked",
    keep: organization.paste === "blocked",
  };
  const on: Record<PrivateValueSwitch, boolean> = {
    commands: switches.commands && !locked.commands,
    paste: switches.paste && !locked.paste,
    keep: switches.keep && switches.paste && !locked.keep,
  };
  const notes = [
    organization.fills === "blocked" ? t("settings.computer.org_blocks_fills")
      : organization.fills === "limited" ? t("settings.computer.org_limits_fills")
      : organization.fills === "ask" ? t("settings.computer.org_asks_fills") : null,
    organization.runs === "blocked" ? t("settings.computer.org_blocks_runs")
      : organization.runs === "limited" ? t("settings.computer.org_limits_runs") : null,
  ].filter((note): note is string => note !== null);
  return (
    <LayoutSection id="private-values">
      <Group title={t("settings.computer.private_values")}>
        <Row>
          <PrivateValueAsk ask={ask} busy={changing !== null} onChoose={(dial) => void change("ask", t("settings.computer.change_failed"), () => desktopBridge.computerSetPrivateValueAsk(dial))} />
        </Row>
      </Group>
      <Group title={t("settings.computer.values_origin")} footnote={notes.length ? <span data-testid="settings-private-values-organization">{notes.join(" ")}</span> : null}>
        {PRIVATE_VALUE_SWITCHES.map(({ name, titleKey, descriptionKey }) => (
          <Row key={name} className="items-center" data-testid={`settings-private-values-${name}`}>
            <RowText>
              <LayoutSectionItemTitle className="flex-wrap gap-x-3">
                {t(titleKey)}
                {locked[name] ? <OrganizationSet />
                  : name === "commands" && organization.commands === "limited" ? <OrganizationSet>{t("settings.computer.some_commands_org")}</OrganizationSet> : null}
              </LayoutSectionItemTitle>
              <LayoutSectionItemDescription>{t(descriptionKey)}</LayoutSectionItemDescription>
            </RowText>
            <Switch
              className="ml-auto shrink-0"
              aria-label={t(titleKey)}
              checked={on[name]}
              disabled={locked[name] || changing !== null || (name === "keep" && !on.paste)}
              onCheckedChange={(checked) => void change(name, t("settings.computer.change_failed"), () => desktopBridge.computerSetPrivateValueSwitch(name, checked))}
            />
          </Row>
        ))}
        {error ? (
          <Row className="items-center">
            <div role="alert" className="min-w-0 flex-1 basis-64 text-sm text-red-11">{error}</div>
            <Button size="sm" variant="outline" className="ml-auto shrink-0" onClick={() => void refresh()}>{t("settings.devices.try_again")}</Button>
          </Row>
        ) : null}
      </Group>
      <div data-testid="settings-private-values-secrets">
        <Group title={t("settings.computer.agent_secrets")} count={secrets.length ? t("settings.computer.secret_count", { count: secrets.length }) : undefined}>
          {secrets.length ? secrets.map((secret) => (
            <PrivateValueSecretRow key={secret.id} secret={secret} changing={changing} remove={(kind, id) => void change(id,
              kind === "kept" || kind === "remembered" ? t("settings.computer.forget_failed") : t("settings.computer.remove_failed"), () => desktopBridge.computerRemovePrivateValue(kind, id))} />
          )) : <Row className="items-center"><LayoutSectionItemDescription>{t("settings.computer.no_secrets")}</LayoutSectionItemDescription></Row>}
        </Group>
      </div>
      <div data-testid="settings-private-values-activity">
        <Group title={t("activity.title")}>
          {activity.length ? [...activity].sort((a, b) => b.at - a.at).map((entry) => <PrivateValueActivityRow key={entry.id} entry={entry} />)
            : <Row className="items-center"><LayoutSectionItemDescription>{t("settings.computer.no_activity")}</LayoutSectionItemDescription></Row>}
        </Group>
      </div>
    </LayoutSection>
  );
}
