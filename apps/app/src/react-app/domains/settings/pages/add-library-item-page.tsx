/** @jsxImportSource react */
import { useEffect, useRef, useState, type Ref } from "react";
import { Check, FileText, Loader2, Plus, Server, Terminal, Trash2 } from "lucide-react";

import { PublicPart, useLayoutProtection } from "@openwork/ui/modules";
import { Button } from "@/components/ui/button";
import type { SecretFieldHandle } from "@/components/secret-field";
import { Textarea } from "@/components/ui/textarea";
import type { DenExternalMcpPreset } from "../../../../app/lib/den";
import {
  mcpServerChecks,
  mcpServerChecksPassed,
  type DenMcpDiscovery,
  type McpServerCheck,
} from "../../../../app/lib/den-mcp-discovery";
import { t } from "../../../../i18n";
import { TextInput } from "../../../design-system/text-input";
import { SecretTextInput } from "../../../design-system/secret-text-input";
import { resolveExtensionIconUrl } from "../../../design-system/extension-icon-src";
import { IconImage } from "../../../design-system/icon-image";
import {
  emptyLibraryMcpConnectionForm,
  withLibraryMcpAuthType,
  type CreateLibraryItemInput,
  type LibraryAuthorableKind,
  type LibraryMcpAuthType,
  type LibraryMcpConnectionForm,
  type LibraryPluginComponentDraft,
  type LibraryPluginComponentKind,
} from "../library";
import { LibraryPage } from "./library-page";
import { McpServerCheckList } from "./mcp-server-check-list";

export const libraryFieldClass = [
  "rounded-xl border-transparent bg-dls-hover shadow-none ring-0",
  "before:hidden before:shadow-none",
  "focus:border-transparent focus:ring-0",
  "focus-visible:border-transparent focus-visible:ring-0",
].join(" ");

export const librarySecretFieldClass = [
  "rounded-xl border-transparent bg-dls-hover shadow-none hover:bg-dls-hover dark:bg-dls-hover dark:hover:bg-dls-hover",
  "has-[[data-slot=input-group-control]:focus-visible]:border-transparent has-[[data-slot=input-group-control]:focus-visible]:ring-0",
].join(" ");

export type AddLibraryItemPageProps = {
  dialog?: boolean;
  onBack?: () => void;
  kind: LibraryAuthorableKind;
  busy?: boolean;
  cloud?: boolean;
  canConfigureMcpConnections?: boolean;
  addsPersonalConnection?: boolean;
  connectorPresets?: DenExternalMcpPreset[];
  checkMcpServer?: (url: string) => Promise<DenMcpDiscovery>;
  crumbs?: Array<{ label: string; onClick?: () => void }>;
  onClose: () => void;
  onCreate: (input: CreateLibraryItemInput) => Promise<unknown>;
};

function titleForKind(kind: LibraryAuthorableKind) {
  switch (kind) {
    case "skill":
      return t("extensions.create_skill_title");
    case "command":
      return t("extensions.create_command_title");
    case "agent":
      return t("extensions.create_agent_title");
    case "mcp":
      return t("extensions.create_mcp_title");
    case "plugin":
      return t("extensions.create_plugin_title");
  }
}

type McpCheckState =
  | { status: "checking" }
  | { status: "done"; checks: McpServerCheck[]; discovery: DenMcpDiscovery; settled: boolean }
  | { status: "unavailable" };

const mcpCheckWords = () => ({
  reachOk: t("extensions.mcp_check_reach_ok"),
  reachFail: t("extensions.mcp_check_reach_fail"),
  protocolOk: (version: string | undefined) => (version
    ? t("extensions.mcp_check_protocol_ok_version", { version })
    : t("extensions.mcp_check_protocol_ok")),
  protocolFail: t("extensions.mcp_check_protocol_fail"),
  signInOauth: t("extensions.mcp_check_sign_in_oauth"),
  signInNone: t("extensions.mcp_check_sign_in_none"),
  signInKey: t("extensions.mcp_check_sign_in_key"),
  signInUnknown: t("extensions.mcp_check_sign_in_unknown"),
  registrationDynamic: t("extensions.mcp_check_registration_dynamic"),
  registrationMetadata: t("extensions.mcp_check_registration_metadata"),
  registrationManual: t("extensions.mcp_check_registration_manual"),
  toolsReady: (count: number) => t("extensions.mcp_check_tools_ready", { count: String(count) }),
  toolsAfterSignIn: t("extensions.mcp_check_tools_after_sign_in"),
  toolsNone: t("extensions.mcp_check_tools_none"),
});

function emptyComponent(kind: LibraryPluginComponentKind, withConnection: boolean): LibraryPluginComponentDraft {
  return {
    kind,
    name: "",
    description: "",
    content: "",
    ...(kind === "mcp" && withConnection ? { connection: emptyLibraryMcpConnectionForm() } : {}),
  };
}

function RadioOption(props: {
  method: LibraryMcpAuthType;
  selected: boolean;
  label: string;
  hint: string;
  disabled: boolean;
  onSelect: () => void;
}) {
  return (
    <PublicPart path="library.create.authentication.choice" value={{ method: props.method, selected: props.selected, disabled: props.disabled }}>
      <button
        type="button"
        role="radio"
        aria-checked={props.selected}
        disabled={props.disabled}
        className="flex w-full items-start gap-2.5 py-2 text-left disabled:cursor-not-allowed disabled:opacity-60"
        onClick={props.onSelect}
      >
        <span
          className={`mt-0.5 size-4 shrink-0 rounded-full ${
            props.selected ? "border-[5px] border-foreground" : "border-[1.5px] border-muted-foreground/50"
          }`}
        />
        <span className="min-w-0">
          <span className="block text-sm font-medium text-dls-text">{props.label}</span>
          <span className="block text-xs text-dls-secondary">{props.hint}</span>
        </span>
      </button>
    </PublicPart>
  );
}

export function McpConnectionFields(props: {
  connection: LibraryMcpConnectionForm;
  disabled: boolean;
  apiKeyField: Ref<SecretFieldHandle>;
  onApiKeyChange: (hasValue: boolean) => void;
  onChange: (update: (connection: LibraryMcpConnectionForm) => LibraryMcpConnectionForm) => void;
}) {
  const { connection, disabled, onChange } = props;
  const authOptions: Array<{ value: LibraryMcpAuthType; label: string; hint: string }> = [
    { value: "oauth", label: t("extensions.add_mcp_auth_oauth"), hint: t("extensions.add_mcp_auth_oauth_hint") },
    { value: "apikey", label: t("extensions.add_mcp_auth_apikey"), hint: t("extensions.add_mcp_auth_apikey_hint") },
    { value: "none", label: t("extensions.add_mcp_auth_none"), hint: t("extensions.add_mcp_auth_none_hint") },
  ];
  return (
    <div className="flex flex-col gap-3">
      <PublicPart path="library.create.authentication" value={{ disabled }}>
        <div role="radiogroup" aria-label={t("extensions.add_mcp_auth_label")}>
          <div className="mb-1 text-sm font-medium text-dls-text">{t("extensions.add_mcp_auth_label")}</div>
          {authOptions.map((option) => (
            <RadioOption
              key={option.value}
              method={option.value}
              selected={connection.authType === option.value}
              label={option.label}
              hint={option.hint}
              disabled={disabled}
              onSelect={() => onChange((current) => withLibraryMcpAuthType(current, option.value))}
            />
          ))}
        </div>
      </PublicPart>
      {connection.authType === "apikey" ? (
        <PublicPart path="library.create.authentication.secret" value={{ disabled }}>
          <SecretTextInput
            id="library-mcp-api-key"
            label={t("extensions.add_mcp_api_key_label")}
            hint={t("extensions.add_mcp_api_key_hint")}
            placeholder="sk-..."
            disabled={disabled}
            handleRef={props.apiKeyField}
            onValueChange={props.onApiKeyChange}
            className={librarySecretFieldClass}
          />
        </PublicPart>
      ) : null}
    </div>
  );
}

function PresetIcon(props: { preset: DenExternalMcpPreset }) {
  const src = resolveExtensionIconUrl({ iconSlug: props.preset.presetId, serviceUrl: props.preset.url });
  return (
    <span aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center rounded-md border border-dls-border bg-white">
      <IconImage src={src} size={14} fallback={<Server size={14} className="text-dls-secondary" />} />
    </span>
  );
}

function PluginConnectorPicker(props: {
  component: LibraryPluginComponentDraft;
  presets: DenExternalMcpPreset[];
  disabled: boolean;
  withConnection: boolean;
  onChange: (patch: Partial<LibraryPluginComponentDraft>) => void;
}) {
  const [custom, setCustom] = useState(props.presets.length === 0);
  const selected = props.presets.find((preset) => preset.url === props.component.content) ?? null;
  return (
    <div className="flex flex-col gap-1.5">
      {props.presets.map((preset) => {
        const active = selected?.presetId === preset.presetId && !custom;
        return (
          <PublicPart key={preset.presetId} path="library.create.plugin.preset" value={{ selected: active, disabled: props.disabled }}>
            <button
              type="button"
              aria-pressed={active}
              disabled={props.disabled}
              className={`flex items-center gap-3 rounded-lg px-2.5 py-2 text-left ${active ? "bg-dls-surface ring-1 ring-dls-border" : "hover:bg-dls-surface"}`}
              onClick={() => {
                setCustom(false);
                props.onChange({
                  name: preset.displayName,
                  content: preset.url,
                  ...(props.withConnection
                    ? { connection: withLibraryMcpAuthType(emptyLibraryMcpConnectionForm(), preset.authType) }
                    : {}),
                });
              }}
            >
              <PresetIcon preset={preset} />
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-medium text-dls-text">{preset.displayName}</span>
                <span className="block truncate text-xs text-dls-secondary">{preset.description}</span>
              </span>
              {active ? <Check size={14} className="shrink-0 text-dls-text" /> : null}
            </button>
          </PublicPart>
        );
      })}
      {props.presets.length > 0 && !custom ? (
        <PublicPart path="library.create.plugin.custom" value={{ label: t("extensions.add_connector_something_else"), disabled: props.disabled }}>
          {({ label }) => (
            <button
              type="button"
              disabled={props.disabled}
              className="self-start px-2.5 py-1 text-xs font-medium text-dls-secondary underline underline-offset-4 hover:text-dls-text"
              onClick={() => {
                setCustom(true);
                props.onChange({ name: "", content: "" });
              }}
            >
              {label}
            </button>
          )}
        </PublicPart>
      ) : null}
      {custom ? (
        <div className="flex flex-col gap-3">
          <PublicPart path="library.create.plugin.name" value={{ kind: "mcp", placeholder: t("extensions.add_connector_name_placeholder"), disabled: props.disabled }}>
            {({ placeholder }) => (
              <TextInput
                value={props.component.name}
                disabled={props.disabled}
                placeholder={placeholder}
                className={libraryFieldClass}
                onChange={(event) => props.onChange({ name: event.currentTarget.value })}
              />
            )}
          </PublicPart>
          <PublicPart path="library.create.plugin.endpoint" value={{ placeholder: "https://mcp.example.com/mcp", disabled: props.disabled }}>
            {({ placeholder }) => (
              <TextInput
                value={props.component.content}
                disabled={props.disabled}
                placeholder={placeholder}
                className={libraryFieldClass}
                onChange={(event) => props.onChange({ content: event.currentTarget.value })}
              />
            )}
          </PublicPart>
        </div>
      ) : null}
    </div>
  );
}

const COMPONENT_ICON: Record<LibraryPluginComponentKind, typeof FileText> = {
  skill: FileText,
  command: Terminal,
  agent: FileText,
  mcp: Server,
};

function componentLabel(kind: LibraryPluginComponentKind) {
  if (kind === "mcp") return t("extensions.kind_connector");
  if (kind === "command") return t("extensions.kind_command");
  if (kind === "agent") return t("extensions.kind_agent");
  return t("extensions.kind_skill");
}

export function AddLibraryItemPage(props: AddLibraryItemPageProps) {
  const kind = props.kind;
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState("");
  const [components, setComponents] = useState<LibraryPluginComponentDraft[]>([]);
  const [connection, setConnection] = useState<LibraryMcpConnectionForm>(emptyLibraryMcpConnectionForm);
  const apiKeyField = useRef<SecretFieldHandle>(null);
  const [hasApiKey, setHasApiKey] = useState(false);
  const pendingApiKey = useRef("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [mcpCheck, setMcpCheck] = useState<McpCheckState | null>(null);
  const checksSettled = mcpCheck?.status === "unavailable" || (mcpCheck?.status === "done" && mcpCheck.settled);
  const configureConnections = props.cloud === true && props.canConfigureMcpConnections === true;
  const personalConnection = kind === "mcp" && props.cloud === true && !configureConnections && props.addsPersonalConnection === true;
  const presets = props.connectorPresets ?? [];
  useLayoutProtection(Boolean(
    name || description || instructions || components.length || hasApiKey || mcpCheck || submitting
    || (kind === "mcp" && configureConnections && connection.authType !== "oauth")
  ));

  useEffect(() => {
    setName("");
    setDescription("");
    setInstructions("");
    setComponents([]);
    setConnection(emptyLibraryMcpConnectionForm());
    setHasApiKey(false);
    pendingApiKey.current = "";
    setError(null);
    setSubmitting(false);
    setMcpCheck(null);
  }, [kind]);

  useEffect(() => {
    setHasApiKey(false);
  }, [connection.authType]);

  useEffect(() => () => {
    pendingApiKey.current = "";
  }, []);

  const needsApiKey = kind === "mcp" && configureConnections && connection.authType === "apikey";

  const handleClose = () => {
    if (submitting) return;
    props.onClose();
  };

  const updateComponent = (index: number, patch: Partial<LibraryPluginComponentDraft>) => {
    setComponents((current) => current.map((component, currentIndex) => (
      currentIndex === index ? { ...component, ...patch } : component
    )));
  };

  const handleSubmit = async () => {
    if (submitting || props.busy) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError(t("extensions.add_name_required"));
      return;
    }
    if (kind === "mcp") {
      if (!instructions.trim()) {
        setError(t("extensions.add_mcp_url_required"));
        return;
      }
      if (!URL.canParse(instructions.trim()) || !/^https:\/\//i.test(instructions.trim())) {
        setError(t("extensions.add_mcp_url_invalid"));
        return;
      }
      if (needsApiKey) {
        const apiKey = apiKeyField.current?.take() ?? "";
        if (!apiKey.trim()) {
          setError(t("extensions.add_mcp_api_key_required"));
          return;
        }
        pendingApiKey.current = apiKey;
      }
    } else if (kind !== "plugin") {
      if (!description.trim()) {
        setError(kind === "skill" ? t("extensions.add_skill_when_required") : t("extensions.add_description_required"));
        return;
      }
      if (!instructions.trim()) {
        setError(kind === "skill" ? t("extensions.add_skill_what_required") : t("extensions.add_instructions_required"));
        return;
      }
    }
    if (kind === "plugin") {
      if (components.length === 0) {
        setError(t("extensions.add_plugin_component_required"));
        return;
      }
      for (const component of components) {
        if (!component.name.trim() || !component.content.trim()) {
          setError(t("extensions.add_plugin_component_incomplete"));
          return;
        }
      }
    }
    setError(null);
    if (kind === "mcp" && props.checkMcpServer && !mcpCheck) {
      void runMcpCheck(props.checkMcpServer, instructions.trim());
      return;
    }
    await create(connection);
  };

  const runMcpCheck = async (check: (url: string) => Promise<DenMcpDiscovery>, url: string) => {
    const request: McpCheckState = { status: "checking" };
    setMcpCheck(request);
    try {
      const discovery = await check(url);
      const checks = mcpServerChecks(discovery, mcpCheckWords());
      setMcpCheck(current => current === request ? { status: "done", discovery, checks, settled: false } : current);
    } catch {
      setMcpCheck(current => current === request ? { status: "unavailable" } : current);
    }
  };

  const editAddress = () => {
    pendingApiKey.current = "";
    setMcpCheck(null);
    setError(null);
  };

  const create = async (withConnection: LibraryMcpConnectionForm) => {
    setSubmitting(true);
    try {
      await props.onCreate({
        name: name.trim(),
        description: description.trim(),
        instructions: instructions.trim(),
        components: kind === "plugin" ? components : undefined,
        connection: kind === "mcp" && configureConnections
          ? { ...withConnection, apiKey: withConnection.authType === "apikey" ? pendingApiKey.current : "" }
          : personalConnection
            ? { ...withConnection, credentialMode: withConnection.authType === "oauth" ? "per_member" : "shared", apiKey: "" }
            : undefined,
      });
      pendingApiKey.current = "";
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("common.something_went_wrong"));
      setSubmitting(false);
    }
  };

  const continueAfterCheck = () => {
    if (submitting || props.busy || !checksSettled) return;
    if (personalConnection && mcpCheck?.status === "done" && mcpCheck.discovery.authentication.kind === "manual_bearer") {
      setError(t("extensions.add_mcp_personal_key_admin"));
      return;
    }
    if (mcpCheck?.status === "done" && mcpCheck.discovery.authentication.kind === "none" && connection.authType !== "none") {
      const adjusted = withLibraryMcpAuthType(connection, "none");
      setConnection(adjusted);
      void create(adjusted);
      return;
    }
    void create(connection);
  };

  const busy = submitting || props.busy === true;
  const submitDisabled = busy || (needsApiKey && !hasApiKey);
  const submitLabel = kind === "plugin"
    ? t("extensions.create_plugin_submit")
    : kind === "skill"
      ? t("extensions.create_skill_submit")
      : kind === "mcp"
        ? (configureConnections || personalConnection) && connection.authType === "oauth"
          ? t("extensions.create_mcp_submit_sign_in")
          : t("extensions.create_mcp_submit")
        : t("extensions.add_create");

  if (mcpCheck) {
    const serverName = name.trim();
    const checks = mcpCheck.status === "done" ? mcpCheck.checks : null;
    const passed = checks ? mcpServerChecksPassed(checks) : mcpCheck.status === "unavailable";
    const warned = checks?.some((check) => check.status === "warn") === true;
    const status = checksSettled ? (passed ? "passed" : "failed") : "checking";
    const heading = mcpCheck.status === "checking" || !checksSettled
      ? t("extensions.mcp_check_title", { name: serverName })
      : !passed
        ? t("extensions.mcp_check_failed", { name: serverName })
        : warned || mcpCheck.status === "unavailable"
          ? t("extensions.mcp_check_done_warn", { name: serverName })
          : t("extensions.mcp_check_done", { name: serverName });
    return (
      <LibraryPage
        dialog={props.dialog}
        title={titleForKind(kind)}
        crumbs={props.crumbs ?? [{ label: titleForKind(kind) }]}
        testId="library-create-page"
        backDisabled={busy}
        onDismiss={handleClose}
        onBack={editAddress}
        footerNote={t("extensions.add_page_just_me_note")}
        actions={(
          <>
            <PublicPart path="library.create.check.edit" value={{ label: t("extensions.mcp_check_edit"), disabled: busy }}>
              {({ label }) => (
                <Button type="button" variant="outline" disabled={busy} onClick={editAddress}>
                  {label}
                </Button>
              )}
            </PublicPart>
            <PublicPart path="library.create.check.continue" value={{ passed, disabled: busy || !checksSettled }}>
              <Button
                type="button"
                disabled={busy || !checksSettled}
                variant={passed ? "default" : "outline"}
                onClick={continueAfterCheck}
              >
                {busy ? <Loader2 size={14} className="animate-spin" /> : null}
                {passed ? t("extensions.mcp_check_continue") : t("extensions.mcp_check_add_anyway")}
              </Button>
            </PublicPart>
          </>
        )}
      >
        <PublicPart path="library.create.check" value={{ state: mcpCheck.status === "unavailable" ? "unavailable" : status }}>
          <div className="flex flex-col gap-1" data-mcp-check-state={status}>
            <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-dls-text">{heading}</h2>
            <p className="text-[13px] text-dls-secondary">
              {mcpCheck.status === "unavailable" ? t("extensions.mcp_check_unavailable") : t("extensions.mcp_check_hint")}
            </p>
            <p className="truncate font-mono text-xs text-dls-secondary">{instructions.trim()}</p>
          </div>
        </PublicPart>
        {mcpCheck.status === "unavailable" ? null : (
          <McpServerCheckList checks={checks} onSettled={() => setMcpCheck(current =>
            current === mcpCheck && current.status === "done" ? { ...current, settled: true } : current
          )} />
        )}
        {error ? (
          <div role="alert" className="rounded-2xl border border-red-6 bg-red-2 px-4 py-3 text-sm text-red-11">
            {error}
          </div>
        ) : null}
      </LibraryPage>
    );
  }

  return (
    <LibraryPage
      dialog={props.dialog}
      title={titleForKind(kind)}
      crumbs={props.crumbs ?? [{ label: titleForKind(kind) }]}
      testId="library-create-page"
      backDisabled={busy}
      onDismiss={handleClose}
      onBack={props.onBack ?? handleClose}
      footerNote={t("extensions.add_page_just_me_note")}
      actions={(
        <>
          <PublicPart path="library.create.cancel" value={{ kind, label: t("common.cancel"), disabled: busy }}>
            {({ label }) => (
              <Button type="button" variant="outline" disabled={busy} onClick={handleClose}>
                {label}
              </Button>
            )}
          </PublicPart>
          <PublicPart path="library.create.submit" value={{ kind, disabled: submitDisabled }}>
            <Button type="button" disabled={submitDisabled} onClick={() => void handleSubmit()}>
              {busy ? <Loader2 size={14} className="animate-spin" /> : null}
              {submitLabel}
            </Button>
          </PublicPart>
        </>
      )}
    >
      {kind === "plugin" ? (
        <div className="flex flex-col gap-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <PublicPart path="library.create.name" value={{ kind, label: t("extensions.add_plugin_name_label"), placeholder: t("extensions.add_plugin_name_placeholder"), disabled: busy }}>
              {({ label, placeholder }) => (
                <TextInput
                  label={label}
                  placeholder={placeholder}
                  value={name}
                  autoFocus
                  disabled={busy}
                  className={libraryFieldClass}
                  onChange={(event) => setName(event.currentTarget.value)}
                />
              )}
            </PublicPart>
            <PublicPart path="library.create.description" value={{ kind, label: t("extensions.add_description_label"), placeholder: t("extensions.add_plugin_description_placeholder"), disabled: busy }}>
              {({ label, placeholder }) => (
                <TextInput
                  label={label}
                  placeholder={placeholder}
                  value={description}
                  disabled={busy}
                  className={libraryFieldClass}
                  onChange={(event) => setDescription(event.currentTarget.value)}
                />
              )}
            </PublicPart>
          </div>

          <div>
            <div className="flex items-center justify-between gap-3">
              <PublicPart path="library.create.plugin.heading" value={{ label: t("extensions.add_plugin_inside") }}>
                {({ label }) => (
                  <h2 className="text-[15px] font-semibold">{label}</h2>
                )}
              </PublicPart>
              <div className="flex flex-wrap gap-2">
                {(["skill", "command", "mcp"] satisfies LibraryPluginComponentKind[]).map((componentKind) => (
                  <PublicPart key={componentKind} path="library.create.plugin.add" value={{ kind: componentKind, label: componentLabel(componentKind), Icon: Plus, disabled: busy }}>
                    {({ label, Icon }) => (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() => setComponents((current) => [...current, emptyComponent(componentKind, configureConnections)])}
                      >
                        <Icon size={14} />
                        {label}
                      </Button>
                    )}
                  </PublicPart>
                ))}
              </div>
            </div>
            {components.length === 0 ? (
              <PublicPart path="library.create.plugin.empty" value={{ label: t("extensions.add_plugin_inside_empty") }}>
                {({ label }) => (
                  <div className="mt-4 rounded-2xl border border-dashed border-dls-border px-6 py-8 text-center text-sm text-dls-secondary">
                    {label}
                  </div>
                )}
              </PublicPart>
            ) : (
              <div className="mt-4 flex flex-col gap-3">
                {components.map((component, index) => {
                  const Icon = COMPONENT_ICON[component.kind];
                  const label = componentLabel(component.kind);
                  return (
                    <div key={`${component.kind}-${index}`} data-plugin-component={component.kind} className="rounded-xl bg-dls-hover/60 p-4">
                      <div className="mb-3 flex items-center justify-between">
                        <div className="flex items-center gap-2 text-sm font-medium">
                          <Icon size={15} className="text-dls-secondary" />
                          {component.kind !== "mcp" && component.name.trim() ? `${label} · ${component.name.trim()}` : label}
                        </div>
                        <PublicPart path="library.create.plugin.remove" value={{ kind: component.kind, Icon: Trash2, disabled: busy }}>
                          {({ Icon: RemoveIcon }) => (
                            <button
                              type="button"
                              disabled={busy}
                              className="text-dls-secondary hover:text-red-11"
                              aria-label={t("extensions.add_plugin_remove_component", { kind: label })}
                              onClick={() => setComponents((current) => current.filter((_, currentIndex) => currentIndex !== index))}
                            >
                              <RemoveIcon size={15} />
                            </button>
                          )}
                        </PublicPart>
                      </div>
                      {component.kind === "mcp" ? (
                        <PluginConnectorPicker
                          component={component}
                          presets={presets}
                          disabled={busy}
                          withConnection={configureConnections}
                          onChange={(patch) => updateComponent(index, patch)}
                        />
                      ) : (
                        <div className="flex flex-col gap-2.5">
                          <PublicPart path="library.create.plugin.name" value={{ kind: component.kind, placeholder: t("extensions.add_component_name_placeholder"), disabled: busy }}>
                            {({ placeholder }) => (
                              <TextInput
                                value={component.name}
                                disabled={busy}
                                aria-label={t("extensions.add_component_name_label", { kind: label })}
                                placeholder={placeholder}
                                className={libraryFieldClass}
                                onChange={(event) => updateComponent(index, { name: event.currentTarget.value })}
                              />
                            )}
                          </PublicPart>
                          <PublicPart path="library.create.plugin.description" value={{ kind: component.kind, placeholder: t("extensions.add_component_description_placeholder"), disabled: busy }}>
                            {({ placeholder }) => (
                              <TextInput
                                value={component.description}
                                disabled={busy}
                                aria-label={t("extensions.add_skill_when_label")}
                                placeholder={placeholder}
                                className={libraryFieldClass}
                                onChange={(event) => updateComponent(index, { description: event.currentTarget.value })}
                              />
                            )}
                          </PublicPart>
                          <PublicPart path="library.create.plugin.instructions" value={{
                            kind: component.kind, disabled: busy,
                            placeholder: component.kind === "skill" ? t("extensions.add_skill_body_placeholder") : t("extensions.add_command_body_placeholder"),
                          }}>
                            {({ placeholder }) => (
                              <Textarea
                                value={component.content}
                                disabled={busy}
                                rows={3}
                                aria-label={t("extensions.add_skill_what_label")}
                                className={libraryFieldClass}
                                placeholder={placeholder}
                                onChange={(event) => updateComponent(index, { content: event.currentTarget.value })}
                              />
                            )}
                          </PublicPart>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-5">
          <PublicPart path="library.create.name" value={{
            kind, label: t("extensions.add_name_label"), disabled: busy,
            placeholder: kind === "skill" ? t("extensions.add_skill_name_placeholder") : kind === "mcp" ? t("extensions.add_connector_name_placeholder") : "",
          }}>
            {({ label, placeholder }) => (
              <TextInput
                label={label}
                value={name}
                autoFocus
                disabled={busy}
                maxLength={64}
                placeholder={placeholder || undefined}
                className={libraryFieldClass}
                onChange={(event) => setName(event.currentTarget.value)}
              />
            )}
          </PublicPart>
          {kind === "mcp" ? (
            <>
              <PublicPart path="library.create.endpoint" value={{ label: t("extensions.add_mcp_url_label"), placeholder: "https://mcp.example.com/mcp", disabled: busy }}>
                {({ label, placeholder }) => (
                  <TextInput
                    label={label}
                    hint={t("extensions.add_mcp_url_hint")}
                    value={instructions}
                    disabled={busy}
                    placeholder={placeholder}
                    className={libraryFieldClass}
                    onChange={(event) => setInstructions(event.currentTarget.value)}
                  />
                )}
              </PublicPart>
              {configureConnections ? (
                <McpConnectionFields
                  connection={connection}
                  disabled={busy}
                  apiKeyField={apiKeyField}
                  onApiKeyChange={setHasApiKey}
                  onChange={(update) => setConnection(update)}
                />
              ) : null}
            </>
          ) : (
            <>
              <PublicPart path="library.create.description" value={{
                kind, disabled: busy,
                label: kind === "skill" ? t("extensions.add_skill_when_label") : t("extensions.add_description_label"),
                placeholder: kind === "skill" ? t("extensions.add_skill_description_placeholder") : "",
              }}>
                {({ label, placeholder }) => (
                  <TextInput
                    label={label}
                    value={description}
                    disabled={busy}
                    maxLength={1024}
                    placeholder={placeholder || undefined}
                    className={libraryFieldClass}
                    onChange={(event) => setDescription(event.currentTarget.value)}
                  />
                )}
              </PublicPart>
              <PublicPart path="library.create.instructions" value={{
                kind, disabled: busy,
                label: kind === "skill" ? t("extensions.add_skill_what_label") : kind === "command" ? t("extensions.add_command_body_label") : t("extensions.add_agent_body_label"),
                placeholder: kind === "skill" ? t("extensions.add_skill_body_placeholder") : "",
              }}>
                {({ label, placeholder }) => (
                  <label className="block">
                    <div className="mb-1 text-sm font-medium text-dls-text">
                      {label}
                    </div>
                    <Textarea
                      value={instructions}
                      disabled={busy}
                      rows={kind === "skill" ? 6 : 8}
                      className={`min-h-32 leading-6 ${libraryFieldClass}`}
                      placeholder={placeholder || undefined}
                      onChange={(event) => setInstructions(event.currentTarget.value)}
                    />
                  </label>
                )}
              </PublicPart>
            </>
          )}
        </div>
      )}

      {error ? (
        <div role="alert" className="rounded-2xl border border-red-6 bg-red-2 px-4 py-3 text-sm text-red-11">
          {error}
        </div>
      ) : null}
    </LibraryPage>
  );
}
