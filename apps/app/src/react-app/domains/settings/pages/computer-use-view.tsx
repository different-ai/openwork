/** @jsxImportSource react */
import { useCallback, useEffect, useEffectEvent, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleCheck, CircleDashed, LoaderCircle, Lock, Monitor, MonitorCheck, MonitorCog, MonitorOff, MonitorX, type LucideIcon } from "lucide-react";
import type { ComputerPermission, ComputerStatus, DesktopCommandResult, PrivateValueSwitch } from "@openwork/types/desktop-ipc";
import { denSessionUpdatedEvent, denSettingsChangedEvent } from "@/app/lib/den-session-events";
import { readGatewayUsageScope, subscribeGatewayUsageScope } from "@/app/lib/gateway-usage-scope";

import { desktopBridge } from "@/app/lib/desktop";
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
import { t } from "@/i18n";

type Busy = "choose" | "reset" | ComputerPermission | null;
type SummaryState = ComputerStatus["readiness"] | "checking" | "off";

const PERMISSIONS: Array<{ id: ComputerPermission; title: string; purpose: string }> = [
  { id: "accessibility", get title() { return t("settings.accessibility"); }, get purpose() { return t("settings.use_app_controls_the_mouse_and_the"); } },
  { id: "screenRecording", get title() { return t("settings.screen_recording"); }, get purpose() { return t("settings.see_app_windows_macos_may_call_it"); } },
];
const STUCK_AFTER_MS = 15_000;

const SUMMARY: Record<SummaryState, { icon: LucideIcon; label: string; tile: string }> = {
  ready: { icon: MonitorCheck, get label() { return t("connect.row_chip_ready"); }, tile: "bg-green-3 text-green-11" },
  "setup-required": { icon: MonitorCog, get label() { return t("common.setup_needed"); }, tile: "bg-amber-3 text-amber-11" },
  unsupported: { icon: MonitorOff, get label() { return t("composer.computer_picker_status_unsupported"); }, tile: "bg-muted text-muted-foreground" },
  unavailable: { icon: MonitorX, get label() { return t("composer.computer_picker_status_unavailable"); }, tile: "bg-muted text-muted-foreground" },
  checking: { icon: Monitor, get label() { return t("settings.checking"); }, tile: "bg-muted text-muted-foreground" },
  off: { icon: Lock, get label() { return t("settings.not_turned_on"); }, tile: "bg-muted text-muted-foreground" },
};

const SEEN = () => t("settings.computer_use_seen");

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
        <Summary state="off" detail={t("settings.computer_use_isnt_turned_on_in_this")} />
      </LayoutStack>
    );
  }

  const targets = status?.targets ?? [];
  const computer = targets.find((target) => target.id === status?.targetId)?.label ?? t("composer.computer_type_this_computer");
  const entry = status?.entry.name ?? "OpenWork";
  const verified = readError ? undefined : status?.permissions;
  const missing = PERMISSIONS.filter((permission) => verified?.[permission.id] !== true);
  const nextPermission = missing[0]?.id;
  const showPermissions = status?.placement === "local" && isMacPlatform() && !["unsupported", "unavailable"].includes(status.readiness);
  const helper = <span className="font-medium text-foreground" data-testid="settings-computer-entry">{entry}</span>;
  const state: SummaryState = readError ? "unavailable" : status?.readiness ?? "checking";
  const detail = readError ? t("settings.couldnt_check_this_computer", { read_error: readError })
    : !status ? undefined
      : status.readiness === "ready" ? t("settings.every_chat_can_use_apps_on_while", { value: status.placement === "local" ? t("settings.this_computer") : computer })
        : showPermissions && status.readiness === "setup-required" ? (missing.length === 1 ? t("settings.turn_on_below", { title: missing[0].title }) : t("settings.turn_on_both_macos_permissions_below"))
          : status.detail;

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
            <SelectTrigger className="w-44" aria-label={t("composer.computer_type_desktop")} data-testid="settings-computer-target">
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
            title={t("settings.macos_permissions")}
            count={verified ? `${PERMISSIONS.length - missing.length} of ${PERMISSIONS.length} on` : undefined}
            footnote={missing.length
              ? <>{t("settings.in_system_settings_turn_on")} {helper}{t("settings.the_helper_openwork_uses_for_computer_use", { seen: SEEN() })}</>
              : <>{t("settings.macos_lists_both_under")} {helper}{t("settings.the_helper_openwork_uses_for_computer_use_2", { seen: SEEN() })}</>}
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
                    <LayoutSectionItemTitle>{permission.title}</LayoutSectionItemTitle>
                    <LayoutSectionItemDescription>{permission.purpose}</LayoutSectionItemDescription>
                    {stuck ? (status?.entry.ours
                      ? <div className="-ml-3 pt-1"><Button size="sm" variant="ghost" disabled={busy !== null} aria-busy={busy === "reset"} data-testid={`settings-computer-reset-${permission.id}`} onClick={() => void act("reset", () => desktopBridge.computerResetPermission(permission.id))}>{t("settings.already_on_reset_and_ask_again")}</Button></div>
                      : <LayoutSectionItemFootnote className="pt-1">{t("settings.already_on_remove_from_the_list_with", { entry })}</LayoutSectionItemFootnote>) : null}
                  </RowText>
                  <div className="ml-auto flex shrink-0 items-center gap-3 self-center">
                    <span className={cn("text-sm", on ? "text-muted-foreground" : waiting ? "text-amber-11" : "sr-only")}>
                      {on ? t("common.on_3") : waiting ? t("settings.waiting_for_macos") : t("common.off")}
                    </span>
                    {!on ? (
                      <Button size="sm" variant={nextPermission === permission.id ? "default" : "outline"} disabled={busy !== null || !verified} aria-busy={busy === permission.id} onClick={() => openPermission(permission.id)}>
                        {t("common.open", { title: permission.title })}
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
  const { icon: Icon, label, tile } = SUMMARY[state];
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
  get drive_upload_file() { return t("session.file_send_title_drive_upload"); },
  get drive_push_file() { return t("settings.save_files_back_to_their_drive"); },
  get gmail_create_draft_with_attachments() { return t("settings.attach_files_to_gmail_drafts"); },
  get outlook_create_draft_with_attachments() { return t("settings.attach_files_to_outlook_drafts"); },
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
      if (current === generation.current) { setState(null); setError(t("settings.couldnt_check_always_allowed_file_sends_try", { message: message(cause) })); }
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
      if (current === generation.current) setError(t("settings.couldnt_remove_permission_try_again", { message: message(cause) }));
    } finally {
      setRemoving(null);
    }
  }

  const grants = state?.enabled ? state.grants : [];
  if (!grants.length && !error) return null;
  return (
    <LayoutSection id="always-allowed-file-sends">
      <Group title={t("settings.always_allowed_file_sends")} count={grants.length ? `${grants.length}` : undefined}>
        {grants.map((grant) => {
          const kind = FILE_SEND_KINDS[grant.kind] ?? grant.kind;
          return (
            <Row key={grant.id} className="items-center">
              <RowText>
                <LayoutSectionItemTitle className="flex-wrap gap-x-3">{kind}</LayoutSectionItemTitle>
                <LayoutSectionItemDescription className="break-all text-xs">
                  {t("settings.files_in")} <span dir="ltr" className="font-mono">{grant.directory}</span>{t("common.with")} {grant.account === "source" ? t("settings.the_account_each_file_came_from") : <span dir="ltr" className="font-mono">{grant.account}</span>}
                </LayoutSectionItemDescription>
              </RowText>
              <Button size="sm" variant="outline" className="ml-auto shrink-0" disabled={removing !== null} aria-busy={removing === grant.id} aria-label={t("settings.remove_from", { kind, directory: grant.directory })} onClick={() => void remove(grant.id)}>{t("action.remove")}</Button>
            </Row>
          );
        })}
        {error ? (
          <Row className="items-center">
            <div role="alert" className="min-w-0 flex-1 basis-64 text-sm text-red-11">{error}</div>
            <Button size="sm" variant="outline" className="ml-auto shrink-0" onClick={() => void refresh()}>{t("common.try_again")}</Button>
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
      if (current === generation.current) setError(t("settings.couldnt_check_remembered_file_sharing_try", { message: message(cause) }));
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
      if (!result.ok) throw new Error(t("settings.permission_wasnt_removed"));
      if (current === generation.current) await refresh();
    } catch (cause) {
      if (current === generation.current) setError(t("settings.couldnt_remove_permission_try_again", { message: message(cause) }));
    } finally {
      setRemoving(null);
    }
  }

  if (!state?.enabled && !error) return null;
  const grants = state?.grants ?? [];
  return (
    <LayoutSection id="remembered-file-sharing">
      <Group
        title={t("settings.remembered_file_sharing")}
        count={!loading && grants.length ? `${grants.length} ${grants.length === 1 ? "folder" : "folders"}` : undefined}
      >
        {loading ? (
          <Row aria-label={t("settings.checking_remembered_file_sharing")} className="items-center">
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
                {grant.blocked ? <span role="status" className="inline-flex items-center gap-1 text-xs font-normal text-muted-foreground"><Lock aria-hidden className="size-3" />{t("common.blocked_by_your_organization")}</span> : null}
              </LayoutSectionItemTitle>
              <LayoutSectionItemDescription className="break-all font-mono text-xs"><span dir="ltr">{grant.folder}</span></LayoutSectionItemDescription>
            </RowText>
            <Button size="sm" variant="outline" className="ml-auto shrink-0" disabled={removing !== null} aria-busy={removing === grant.id} aria-label={t("settings.remove_file_sharing_with_from", { origin: grant.origin, folder: grant.folder })} onClick={() => void remove(grant.id)}>{t("action.remove")}</Button>
          </Row>
        ))}
        {!loading && !error && state?.enabled && !grants.length ? (
          <Row className="items-center">
            <LayoutSectionItemDescription>{t("settings.no_folders_shared_automatically_choose_a")}</LayoutSectionItemDescription>
          </Row>
        ) : null}
        {error ? (
          <Row className="items-center">
            <div role="alert" className="min-w-0 flex-1 basis-64 text-sm text-red-11">{error}</div>
            <Button size="sm" variant="outline" className="ml-auto shrink-0" onClick={() => void refresh()}>{t("common.try_again")}</Button>
          </Row>
        ) : null}
      </Group>
    </LayoutSection>
  );
}

const PRIVATE_VALUES_REFRESH_MS = 15_000;

const PRIVATE_VALUE_SWITCHES: Array<{ name: PrivateValueSwitch; title: string; description: string }> = [
  { name: "commands", get title() { return t("settings.get_values_from_commands"); }, get description() { return t("settings.openwork_runs_a_command_you_approve_such"); } },
  { name: "paste", get title() { return t("settings.paste_values_into_the_card"); }, get description() { return t("settings.the_agent_asks_you_paste_the_value"); } },
  { name: "keep", get title() { return t("settings.keep_a_pasted_value_for_the_chat"); }, get description() { return t("settings.offers_to_keep_a_value_you_paste"); } },
];

function OrganizationSet({ children = t("common.set_by_your_organization") }: { children?: ReactNode }) {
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
  const error = failed || (listed.error ? t("settings.couldnt_check_private_values_try_again", { message: message(listed.error) }) : "");

  async function refresh() {
    setFailed("");
    await listed.refetch();
  }

  async function change(id: string, problem: string, action: () => Promise<{ ok: boolean }>) {
    if (changing) return;
    setChanging(id);
    setFailed("");
    try {
      if (!(await action()).ok) throw new Error(t("settings.nothing_changed"));
      await listed.refetch();
    } catch (cause) {
      setFailed(t("settings.problem_try_again", { problem, message: message(cause) }));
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
    organization.fills === "blocked" ? t("settings.your_organization_blocks_filling_private")
      : organization.fills === "limited" ? t("settings.your_organization_limits_the_websites_private")
      : organization.fills === "ask" ? t("settings.your_organization_asks_you_before_every_fill") : null,
    organization.runs === "blocked" ? t("settings.your_organization_blocks_giving_private_values")
      : organization.runs === "limited" ? t("settings.your_organization_limits_the_programs_private") : null,
  ].filter((note): note is string => note !== null);
  return (
    <LayoutSection id="private-values">
      <Group title={t("settings.private_values")}>
        <Row>
          <PrivateValueAsk ask={ask} busy={changing !== null} onChoose={(dial) => void change("ask", t("settings.couldnt_change_the_setting"), () => desktopBridge.computerSetPrivateValueAsk(dial))} />
        </Row>
      </Group>
      <Group title={t("settings.where_values_come_from")} footnote={notes.length ? <span data-testid="settings-private-values-organization">{notes.join(" ")}</span> : null}>
        {PRIVATE_VALUE_SWITCHES.map(({ name, title, description }) => (
          <Row key={name} className="items-center" data-testid={`settings-private-values-${name}`}>
            <RowText>
              <LayoutSectionItemTitle className="flex-wrap gap-x-3">
                {title}
                {locked[name] ? <OrganizationSet />
                  : name === "commands" && organization.commands === "limited" ? <OrganizationSet>{t("settings.some_commands_are_set_by_your_organization")}</OrganizationSet> : null}
              </LayoutSectionItemTitle>
              <LayoutSectionItemDescription>{description}</LayoutSectionItemDescription>
            </RowText>
            <Switch
              className="ml-auto shrink-0"
              aria-label={title}
              checked={on[name]}
              disabled={locked[name] || changing !== null || (name === "keep" && !on.paste)}
              onCheckedChange={(checked) => void change(name, t("settings.couldnt_change_the_setting"), () => desktopBridge.computerSetPrivateValueSwitch(name, checked))}
            />
          </Row>
        ))}
        {error ? (
          <Row className="items-center">
            <div role="alert" className="min-w-0 flex-1 basis-64 text-sm text-red-11">{error}</div>
            <Button size="sm" variant="outline" className="ml-auto shrink-0" onClick={() => void refresh()}>{t("common.try_again")}</Button>
          </Row>
        ) : null}
      </Group>
      <div data-testid="settings-private-values-secrets">
        <Group title={t("settings.secrets_the_agent_can_use")} count={secrets.length ? `${secrets.length} ${secrets.length === 1 ? "secret" : "secrets"}` : undefined}>
          {secrets.length ? secrets.map((secret) => (
            <PrivateValueSecretRow key={secret.id} secret={secret} changing={changing} remove={(kind, id) => void change(id,
              kind === "kept" || kind === "remembered" ? t("settings.couldnt_forget_it") : t("settings.couldnt_remove_it"), () => desktopBridge.computerRemovePrivateValue(kind, id))} />
          )) : <Row className="items-center"><LayoutSectionItemDescription>{t("settings.nothing_yet_a_secret_appears_here_after")}</LayoutSectionItemDescription></Row>}
        </Group>
      </div>
      <div data-testid="settings-private-values-activity">
        <Group title={t("activity.title")}>
          {activity.length ? [...activity].sort((a, b) => b.at - a.at).map((entry) => <PrivateValueActivityRow key={entry.id} entry={entry} />)
            : <Row className="items-center"><LayoutSectionItemDescription>{t("settings.no_uses_since_openwork_started")}</LayoutSectionItemDescription></Row>}
        </Group>
      </div>
    </LayoutSection>
  );
}
