/** @jsxImportSource react */
import { useRef, useState } from "react";
import { ArrowRight, ArrowUpRight, Check, ChevronRight, Info, Loader2, LockKeyhole, Search, Server } from "lucide-react";

import { PublicPart, useLayoutProtection } from "@openwork/ui/modules";
import { Button } from "@/components/ui/button";
import type { SecretFieldHandle } from "@/components/secret-field";
import type { DenExternalMcpConnection, DenExternalMcpPreset } from "../../../../app/lib/den";
import { t } from "../../../../i18n";
import type { ProviderSettingsLink } from "../../connections/connection-sign-in-problem";
import { canMemberAuthorizeConnection } from "../../connections/native-provider-connections";
import { isOrgMcpConnectionReady } from "../extension-items";
import { resolveExtensionIconUrl } from "../../../design-system/extension-icon-src";
import { IconImage } from "../../../design-system/icon-image";
import { SecretTextInput } from "../../../design-system/secret-text-input";
import { librarySecretFieldClass } from "./add-library-item-page";
import { LibraryPage } from "./library-page";
import { connectorNeedsOrganizationApp, groupConnectorPresets, matchesConnector, needsAccessRequest, type ConnectorAccess, type ConnectorGroup } from "../connector-catalog";
import { ConnectorAccessRequest, RequestStatus, type AccessRequestContext } from "./connector-access-request";

type DiscoveryAccess = ConnectorAccess & { request: AccessRequestContext };
export { connectorNeedsOrganizationApp } from "../connector-catalog";

export function connectorSummary(preset: Pick<DenExternalMcpPreset, "description">) {
  const first = preset.description.split(/\.\s/)[0]?.trim() ?? "";
  return first.replace(/\.$/, "");
}

export type LibraryConnectorSetupInput = {
  apiKey?: string;
};

const bundledIcons = new Set(["google-workspace", "microsoft-365", "slack", "github", "hubspot", "linear", "notion", "stripe", "sentry", "context7"]);

function groupHeading(kind: ConnectorGroup) {
  switch (kind) {
    case "signin": return t("extensions.connector_ready_signin");
    case "setup": return t("extensions.state_needs_admin_setup");
    case "request": return t("extensions.available_by_request");
    case "key": return t("extensions.connector_requires_key");
    case "instant": return t("extensions.connector_ready_none");
    case "added": return t("extensions.connector_already_added");
  }
}

type CatalogConnection = Pick<
  DenExternalMcpConnection,
  "authType" | "credentialMode" | "connected" | "connectedForMe" | "needsReconnect" | "missingFeatures" | "credentialHealth"
>;

export function catalogConnectionNeedsSignIn(connection: CatalogConnection) {
  return connection.authType === "oauth"
    && connection.credentialMode === "per_member"
    && canMemberAuthorizeConnection(connection)
    && !isOrgMcpConnectionReady(connection);
}

function ConnectorIcon(props: { preset: DenExternalMcpPreset; size?: "sm" | "md"; guided?: boolean }) {
  const { presetId, url } = props.preset;
  const src = resolveExtensionIconUrl({ iconSrc: props.guided && bundledIcons.has(presetId) ? `/ext-${presetId}.svg` : undefined, iconSlug: presetId, serviceUrl: url });
  const box = props.size === "md" ? "size-10 rounded-xl" : "size-8 rounded-lg";
  return (
    <span aria-hidden="true" className={`flex ${box} shrink-0 items-center justify-center border border-dls-border bg-white`}>
      <IconImage src={src} size={16} fallback={<span className="text-xs font-medium text-dls-secondary">{props.preset.displayName.slice(0, 1)}</span>} />
    </span>
  );
}

export type LibraryConnectorCatalogSignIn = {
  needsAdmin?: boolean;
  onSignIn: () => void;
  busy: boolean;
  problem?: { reason: string; settings: ProviderSettingsLink | null };
  onOpenSettings?: (url: string) => void;
};

export type LibraryConnectorCatalogState =
  | { kind: "loading" }
  | { kind: "error"; onRetry: () => void }
  | { kind: "ready" };

function CatalogRow({ preset, added, signIn, onPick, guided, access, picker }: {
  picker?: boolean;
  access?: DiscoveryAccess;
  preset: DenExternalMcpPreset;
  added: boolean;
  signIn?: LibraryConnectorCatalogSignIn;
  onPick: (preset: DenExternalMcpPreset) => void;
  guided?: boolean;
}) {
  const needsSetup = guided && !added && connectorNeedsOrganizationApp(preset, true);
  const connect = guided && !needsSetup && preset.authType === "oauth";
  const settings = signIn?.problem?.settings;
  const hint = picker && !added && preset.authType === "apikey" ? t("extensions.connector_requires_key")
    : picker && needsSetup ? t("extensions.state_needs_admin_setup")
    : needsSetup && !access ? t("extensions.connector_admin_first", { name: preset.displayName }) : connectorSummary(preset);
  if (picker && !added && !(access && needsAccessRequest(preset, access))) {
    return (
      <PublicPart path="library.catalog.entry" value={{ added, needsSetup: Boolean(needsSetup), problem: false }}>
        <PublicPart path="library.catalog.entry.pick" value={{ needsSetup: Boolean(needsSetup), connect: Boolean(connect) }}>
          <Button type="button" variant="ghost" data-connector={preset.displayName} className="h-auto w-full justify-start gap-3 rounded-lg px-2 py-2 text-left"
            onClick={() => onPick(preset)}>
            <ConnectorIcon preset={preset} guided />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium">{preset.displayName}</span>
              {hint && <span className="block truncate text-xs font-normal text-dls-secondary">{hint}</span>}
            </span>
            <ChevronRight aria-hidden className="size-4 text-dls-secondary" />
          </Button>
        </PublicPart>
      </PublicPart>
    );
  }
  return (
    <PublicPart path="library.catalog.entry" value={{ added, needsSetup: Boolean(needsSetup), problem: Boolean(signIn?.problem) }}>
      <div data-connector={preset.displayName} data-state={needsSetup ? "needs-setup" : undefined} className={picker ? "flex items-center gap-3 px-2 py-2" : "flex items-center gap-3 border-b border-dls-border/60 py-2.5 last:border-b-0"}>
        <ConnectorIcon preset={preset} guided={guided} />
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium text-dls-text">{preset.displayName}</p>
          {signIn?.problem ? (
            <p role="status" data-testid="library-connector-problem" className="text-xs text-red-11">{signIn.problem.reason}</p>
          ) : <p className={needsSetup ? "text-xs text-dls-secondary" : "truncate text-xs text-dls-secondary"}>{hint}</p>}
        </div>
        {signIn?.needsAdmin && access && !access.canSetUp ? (
          <PublicPart path="library.catalog.entry.request" value={{ custom: false }}>
            <ConnectorAccessRequest context={access.request} name={preset.displayName} presetId={preset.presetId} />
          </PublicPart>
        ) : signIn?.needsAdmin ? (
          <PublicPart path="library.catalog.entry.setup" value={{}}>
            <Button type="button" variant="outline" size="sm" onClick={signIn.onSignIn} aria-label={t("extensions.connector_see_setup_named", { name: preset.displayName })}>{t("extensions.connector_see_setup")}</Button>
          </PublicPart>
        ) : settings && signIn?.onOpenSettings ? (
          <PublicPart path="library.catalog.entry.settings" value={{}}>
            <Button type="button" variant="outline" size="sm" onClick={() => signIn.onOpenSettings?.(settings.url)}>
              {settings.label}<ArrowUpRight size={13} aria-hidden="true" />
            </Button>
          </PublicPart>
        ) : signIn ? (
          <PublicPart path="library.catalog.entry.signIn" value={{ disabled: signIn.busy }}>
            <Button type="button" size="sm" variant={picker ? "secondary" : "default"} aria-label={t("extensions.connector_sign_in_with", { name: preset.displayName })} disabled={signIn.busy} onClick={signIn.onSignIn}>
              {signIn.busy ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : null}
              {picker ? t("extensions.row_chip_sign_in") : t("extensions.connector_sign_in_with", { name: preset.displayName })}
            </Button>
          </PublicPart>
        ) : added ? (
          <PublicPart path="library.catalog.entry.added" value={{ label: t("extensions.connector_added"), Icon: Check }}>
            {({ label, Icon }) => (
              <span className="flex items-center gap-1 text-xs text-dls-secondary"><Icon size={12} />{label}</span>
            )}
          </PublicPart>
        ) : access && needsAccessRequest(preset, access) ? (
          <PublicPart path="library.catalog.entry.request" value={{ custom: false }}>
            <ConnectorAccessRequest context={access.request} name={preset.displayName} presetId={preset.presetId} />
          </PublicPart>
        ) : (
          <PublicPart path="library.catalog.entry.pick" value={{ needsSetup: Boolean(needsSetup), connect: Boolean(connect) }}>
            <Button type="button" variant={needsSetup ? "outline" : connect ? "default" : "secondary"} size="sm"
              aria-label={needsSetup ? t("extensions.connector_see_setup_named", { name: preset.displayName }) : connect ? t("extensions.connector_connect_named", { name: preset.displayName }) : t("extensions.connector_add_named", { name: preset.displayName })}
              onClick={() => onPick(preset)}>
              {needsSetup ? t("extensions.connector_see_setup") : connect ? t("connect.row_action_connect") : t("extensions.connector_add")}
            </Button>
          </PublicPart>
        )}
      </div>
    </PublicPart>
  );
}

function CatalogFrame({ embedded, onBack, children }: { embedded?: boolean; onBack: () => void; children: React.ReactNode }) {
  if (embedded) return <div data-testid="library-connector-catalog" className="flex flex-col gap-5">{children}</div>;
  return <LibraryPage title={t("extensions.connector_catalog_title")} crumbs={[{ label: t("extensions.connector_catalog_title") }]} testId="library-connector-catalog" onBack={onBack}>
    {children}
  </LibraryPage>;
}

export function LibraryConnectorCatalogPage(props: {
  guided?: boolean;
  embedded?: boolean;
  access?: DiscoveryAccess;
  preview?: boolean;
  picker?: boolean;
  onBrowse?: () => void;
  search?: { query: string; setQuery: (value: string) => void };
  presets: DenExternalMcpPreset[];
  loadState: LibraryConnectorCatalogState;
  addedUrls: Set<string>;
  signInsByUrl?: ReadonlyMap<string, LibraryConnectorCatalogSignIn>;
  onBack: () => void;
  onPick: (preset: DenExternalMcpPreset) => void;
  onSomethingElse: () => void;
}) {
  const [localQuery, setLocalQuery] = useState("");
  const [expanded, setExpanded] = useState(false);
  const query = props.search?.query ?? localQuery;
  const setQuery = props.search?.setQuery ?? setLocalQuery;
  const row = (preset: DenExternalMcpPreset) => {
    const added = Boolean(preset.url) && props.addedUrls.has(preset.url);
    return <CatalogRow picker={props.picker} key={preset.presetId} preset={preset} added={added} guided={props.guided} access={props.access} onPick={props.onPick} signIn={added ? props.signInsByUrl?.get(preset.url) : undefined} />;
  };
  const needle = query.trim().toLowerCase();
  const matches = props.presets.filter(preset => props.guided ? matchesConnector(preset, needle)
    : !needle || `${preset.displayName} ${preset.description}`.toLowerCase().includes(needle));
  const visible = props.picker
    ? matches.filter(preset => needle || !props.addedUrls.has(preset.url) || props.signInsByUrl?.has(preset.url))
      .sort((a, b) => a.displayName.localeCompare(b.displayName))
    : matches;
  const { loadState } = props;
  const requestCustom = props.access && !props.access.canAddPersonal && !props.access.canSetUp;
  const customRequests = props.preview ? [] : props.access?.request.requests?.items.filter(item =>
    item.presetId === "custom" && item.name.toLowerCase().includes(needle)) ?? [];
  const showCustom = (!props.picker || requestCustom) && !props.preview && (!props.embedded || requestCustom || !visible.length) && (!needle || !visible.length || !props.guided);
  const emptyMessage = props.picker && !needle && matches.length && !visible.length
    ? t("extensions.connector_already_added")
    : props.presets.length === 0
    ? t("extensions.connector_catalog_no_connectors")
    : t("extensions.connector_catalog_no_matches");
  return (
    <CatalogFrame embedded={props.embedded} onBack={props.onBack}>
      {props.embedded ? !props.picker && !props.preview && !needle && (
        <div>
          <PublicPart path="library.catalog.heading" value={{ label: t("extensions.discover_connectors") }}>
            {({ label }) => (
              <h2 className="text-base font-medium text-dls-text">{label}</h2>
            )}
          </PublicPart>
          <p className="mt-1 text-[13px] text-dls-secondary">{t(props.access?.canSetUp ? "extensions.discover_intro" : "extensions.discover_member")}</p>
        </div>
      ) : (
        <PublicPart path="library.catalog.search" value={{ placeholder: t("extensions.connector_catalog_filter"), Icon: Search, searching: Boolean(needle) }}>
          {({ placeholder, Icon }) => (
            <label className="relative block">
              <Icon size={14} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-dls-secondary" />
              <input type="search" value={query} aria-label={placeholder} placeholder={placeholder}
                className="h-9 w-full rounded-lg border border-dls-border bg-background pr-3 pl-8 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                onChange={event => setQuery(event.currentTarget.value)} />
            </label>
          )}
        </PublicPart>
      )}
      <div className="flex flex-col">
        {customRequests.length > 0 && <section aria-label={t("extensions.request_heading")}>
          <h3 className="border-b border-dls-border/60 pb-2 text-[13px] font-medium">{t("extensions.request_heading")}</h3>
          {customRequests.map(item => <div key={item.id} className="flex items-center justify-between gap-3 border-b border-dls-border/60 py-3 text-sm">
            <span className="truncate">{item.name}</span><RequestStatus status={item.status} />
          </div>)}
        </section>}
        {props.guided && !props.picker ? groupConnectorPresets(visible, props.addedUrls, props.signInsByUrl, props.access).map(({ kind, items }) => {
          const showMore = kind === "signin" && !needle && items.length > 4;
          return (
            <PublicPart key={kind} path="library.catalog.group" value={{ kind, count: items.length }}>
              <section aria-label={groupHeading(kind)} data-catalog-section={kind} className="mt-6 first:mt-0">
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-dls-border/60 pb-2">
                  <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-dls-text">
                    {kind === "setup" && <LockKeyhole size={14} strokeWidth={1.5} className="text-dls-secondary" aria-hidden="true" />}
                    {groupHeading(kind)}
                  </h3>
                  {kind === "setup" && <span className="text-xs text-dls-secondary">{t("extensions.connector_setup_brief")}</span>}
                </div>
                <div>{(showMore && !expanded ? items.slice(0, 4) : items).map(row)}</div>
                {showMore && (
                  <PublicPart path="library.catalog.group.expand" value={{
                    expanded, invoke: () => setExpanded(current => !current),
                    label: expanded ? t("extensions.connector_less") : t("extensions.connector_more", { count: items.length - 4 }),
                  }}>
                    {({ label, invoke }) => (
                      <Button type="button" variant="ghost" size="sm" className="-ml-2 text-xs text-dls-secondary" aria-expanded={expanded} onClick={invoke}>
                        {label}
                      </Button>
                    )}
                  </PublicPart>
                )}
              </section>
            </PublicPart>
          );
        }) : visible.map(row)}
        {loadState.kind === "loading" ? (
          <p role="status" className="flex items-center justify-center gap-2 py-6 text-sm text-dls-secondary">
            <Loader2 aria-hidden="true" size={14} className="animate-spin motion-reduce:animate-none" />
            {t("extensions.connector_catalog_loading")}
          </p>
        ) : loadState.kind === "error" ? (
          <div className="flex flex-col items-center gap-2 py-6">
            <p role="alert" className="text-sm text-dls-text">{t("extensions.connector_catalog_error")}</p>
            <PublicPart path="library.catalog.retry" value={{ label: t("common.retry") }}>
              {({ label }) => (
                <Button type="button" variant="outline" size="sm" onClick={loadState.onRetry}>{label}</Button>
              )}
            </PublicPart>
          </div>
        ) : !visible.length && !props.preview && !customRequests.length ? (
          <PublicPart path="library.catalog.empty" value={{ label: emptyMessage, searching: Boolean(needle) }}>
            {({ label }) => (
              <p role="status" className="py-6 text-center text-sm text-dls-secondary">{label}</p>
            )}
          </PublicPart>
        ) : null}
        {props.preview && (
          <PublicPart path="library.catalog.browse" value={{ label: t("extensions.discover_more"), Icon: ArrowRight, invoke: () => props.onBrowse?.() }}>
            {({ label, Icon, invoke }) => (
              <Button type="button" variant="ghost" size="sm" className="group -ml-2 w-fit text-dls-secondary" onClick={invoke}>
                {label}<Icon className="transition-transform duration-150 ease-out motion-safe:group-hover:translate-x-0.5 motion-reduce:transition-none" />
              </Button>
            )}
          </PublicPart>
        )}
      </div>
      {showCustom && <div className="flex items-center gap-3 rounded-xl border border-dashed border-dls-border px-3 py-3">
        <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-dls-border text-dls-secondary">
          <Server size={15} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium text-dls-text">{t("extensions.connector_something_else_title")}</p>
          <p className="text-xs text-dls-secondary">{t(requestCustom ? "extensions.request_custom_hint" : "extensions.connector_something_else_hint")}</p>
        </div>
        {requestCustom && props.access ? (
          <PublicPart path="library.catalog.entry.request" value={{ custom: true }}>
            <ConnectorAccessRequest context={props.access.request} />
          </PublicPart>
        ) : (
          <PublicPart path="library.catalog.custom" value={{ label: t("extensions.connector_add_mcp") }}>
            {({ label }) => (
              <Button type="button" variant="secondary" size="sm" onClick={props.onSomethingElse}>{label}</Button>
            )}
          </PublicPart>
        )}
      </div>}
    </CatalogFrame>
  );
}

export function LibraryConnectorSetupPage(props: {
  dialog?: boolean;
  onDismiss?: () => void;
  guided?: boolean;
  preset: DenExternalMcpPreset;
  canSetUpOrganizationApp: boolean;
  onSetUpInCloud?: () => void;
  internalSetup?: boolean;
  onBack: () => void;
  onCatalog: () => void;
  onSubmit: (input: LibraryConnectorSetupInput) => Promise<void>;
}) {
  const { preset } = props;
  const apiKeyField = useRef<SecretFieldHandle>(null);
  const [hasApiKey, setHasApiKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const needsOrganizationApp = connectorNeedsOrganizationApp(preset, props.guided);
  const lockedForMember = needsOrganizationApp && !props.canSetUpOrganizationApp;
  const signsIn = preset.authType === "oauth";
  const submitDisabled = busy || (preset.authType === "apikey" && !hasApiKey);
  useLayoutProtection(busy || hasApiKey);

  const submit = async () => {
    if (needsOrganizationApp || submitDisabled) return;
    const apiKey = preset.authType === "apikey" ? apiKeyField.current?.take() ?? "" : "";
    if (preset.authType === "apikey" && !apiKey.trim()) {
      setError(t("extensions.add_mcp_api_key_required"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await props.onSubmit({
        ...(preset.authType === "apikey" ? { apiKey: apiKey.trim() } : {}),
      });
    } catch (cause) {
      setError(cause instanceof Error && cause.message.trim() ? cause.message : t("common.something_went_wrong"));
      setBusy(false);
    }
  };

  const note = preset.authType === "apikey"
    ? t("extensions.connector_note_key")
    : preset.authType === "none"
      ? t("extensions.connector_note_none")
      : needsOrganizationApp
        ? props.canSetUpOrganizationApp
          ? t("extensions.connector_note_org_app_admin", { name: preset.displayName })
          : t("extensions.connector_note_org_app_member", { name: preset.displayName })
        : t("extensions.connector_note_sign_in", { name: preset.displayName });
  const lockedReason = t("extensions.connector_org_app_locked_reason", { name: preset.displayName });

  const primaryAction = needsOrganizationApp
    ? props.canSetUpOrganizationApp
      ? (
        <PublicPart path="library.setup.cloud" value={{ disabled: !props.onSetUpInCloud }}>
          <Button type="button" disabled={!props.onSetUpInCloud} onClick={() => props.onSetUpInCloud?.()}>
            {props.internalSetup ? t("extensions.connector_set_up_admin") : t("extensions.connector_set_up_in_cloud")}
            {props.internalSetup ? <ArrowRight size={14} aria-hidden="true" /> : <ArrowUpRight size={14} aria-hidden="true" />}
          </Button>
        </PublicPart>
      )
      : (
        <PublicPart path="library.setup.locked" value={{ disabled: true }}>
          <Button
            type="button"
            variant="outline"
            disabled
            focusableWhenDisabled
            title={lockedReason}
            data-testid="library-connector-locked"
            className="text-muted-foreground"
          >
            <LockKeyhole size={14} aria-hidden="true" />
            {t("extensions.connector_sign_in_with", { name: preset.displayName })}
            <span className="sr-only">. {lockedReason}</span>
          </Button>
        </PublicPart>
      )
    : (
      <PublicPart path="library.setup.submit" value={{ method: preset.authType, disabled: submitDisabled }}>
        <Button type="button" disabled={submitDisabled} onClick={() => void submit()}>
          {busy ? <Loader2 size={14} className="animate-spin" /> : null}
          {signsIn ? t("extensions.connector_sign_in_with", { name: preset.displayName }) : t("extensions.connector_add")}
        </Button>
      </PublicPart>
    );

  return (
    <LibraryPage
      dialog={props.dialog}
      onDismiss={props.onDismiss}
      title={t("extensions.connector_setup_title", { name: preset.displayName })}
      subtitle={connectorSummary(preset)}
      icon={<ConnectorIcon preset={preset} size="md" guided={props.guided} />}
      crumbs={[{ label: t("extensions.connector_catalog_title"), onClick: props.onCatalog }, { label: preset.displayName }]}
      testId="library-connector-setup"
      backDisabled={busy}
      onBack={props.onBack}
      footerNote={needsOrganizationApp ? undefined : t("extensions.add_page_just_me_note")}
      actions={(
        <>
          <PublicPart path="library.setup.cancel" value={{ label: props.guided && !props.dialog ? t("extensions.connector_go_back") : t("common.cancel"), disabled: busy }}>
            {({ label }) => (
              <Button type="button" variant="outline" disabled={busy} onClick={props.onDismiss ?? (props.guided ? props.onCatalog : props.onBack)}>{label}</Button>
            )}
          </PublicPart>
          {primaryAction}
        </>
      )}
    >
      {props.guided && signsIn ? (
        <section aria-labelledby="library-connector-before">
          <h2 id="library-connector-before" className="mb-2 text-sm font-medium text-dls-text">{t("extensions.connector_before_setup")}</h2>
          <p className="text-[13px] text-dls-secondary">{needsOrganizationApp
            ? preset.presetId === "slack" ? t("extensions.connector_slack_scope")
              : preset.presetId === "google-workspace" ? t("extensions.connector_google_scope")
              : preset.presetId === "microsoft-365" ? t("extensions.connector_microsoft_scope") : t("extensions.connector_admin_scope")
            : t("extensions.connector_review_scope", { name: preset.displayName })}</p>
        </section>
      ) : !props.guided ? (
        <section aria-labelledby="library-connector-can-do">
          <h2 id="library-connector-can-do" className="mb-2 text-sm font-medium text-dls-text">{t("extensions.connector_can_do")}</h2>
          <ul className="flex flex-col gap-1.5 text-[13px] text-dls-secondary">
            <li className="flex items-center gap-2"><Check size={13} className="shrink-0" />{t("extensions.connector_can_read", { summary: connectorSummary(preset).toLowerCase() })}</li>
            <li className="flex items-center gap-2"><Check size={13} className="shrink-0" />{t("extensions.connector_can_act")}</li>
          </ul>
        </section>
      ) : null}
      <PublicPart path="library.setup.notice" value={{ locked: lockedForMember, needsSetup: needsOrganizationApp }}>
        <div
          data-testid="library-connector-note"
          data-state={needsOrganizationApp ? (lockedForMember ? "locked" : "needs-setup") : undefined}
          className="flex flex-col gap-3 rounded-lg bg-dls-hover px-3.5 py-3"
        >
          {needsOrganizationApp ? (
            <div className="flex items-start gap-2 text-[13px]">
              {lockedForMember
                ? <LockKeyhole size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-dls-secondary" />
                : <Info size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-dls-secondary" />}
              <div className="flex min-w-0 flex-col gap-0.5">
                <p className="font-medium text-dls-text">{t("extensions.connector_org_app_state")}</p>
                <p className="text-dls-secondary">{note}</p>
                {props.guided && <p className="mt-1 text-dls-secondary">{t("extensions.connector_setup_time")}</p>}
              </div>
            </div>
          ) : (
            <p className="flex items-start gap-2 text-[13px] text-dls-secondary">
              <Info size={15} className="mt-0.5 shrink-0" />
              <span>{note}</span>
            </p>
          )}
          {preset.authType === "apikey" ? (
            <PublicPart path="library.setup.secret" value={{ disabled: busy }}>
              <SecretTextInput
                id="library-connector-api-key"
                label={t("extensions.add_mcp_api_key_label")}
                disabled={busy}
                handleRef={apiKeyField}
                onValueChange={setHasApiKey}
                className={librarySecretFieldClass}
              />
            </PublicPart>
          ) : null}
        </div>
      </PublicPart>
      {error ? <p role="alert" className="text-[13px] text-red-11">{error}</p> : null}
    </LibraryPage>
  );
}
