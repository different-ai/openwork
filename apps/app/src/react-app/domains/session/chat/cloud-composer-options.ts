import { useCallback, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Agent } from "@opencode-ai/sdk/v2/client";
import type { CloudChatTurn } from "@openwork/types/den/remote-sessions";

import { readDenSettings, type DenExternalMcpConnection } from "@/app/lib/den";
import type { ModelRef, SlashCommandOption } from "@/app/types";
import { encodeConnectorToken, skillSlashCommandName } from "@/react-app/kernel/capability-draft";
import { cloudTurnContext } from "@/react-app/kernel/cloud-chat-send";
import { getVerifiedDenIdentity, subscribeVerifiedDenIdentity } from "@/react-app/kernel/den-auth-context";
import { canRetryCloudCatalog, cloudCatalogStatus } from "@/react-app/kernel/cloud-catalog-state";
import { cloudRunsQuery } from "../remote-threads/cloud-runs-query";
import { useRemoteHelperScope } from "../remote-threads/use-remote-helper-scope";
import { useCloudChatAccess } from "../status/use-desktop-feature";
import type { ComposerSessionState } from "../surface/composer-state-store";
import {
  connectPluginsForComposer,
  listAssignedConnectCapabilities,
  type ConnectSkillCard,
} from "../surface/connect-capability-inventory";
import { parseConnectSkillToken } from "../surface/composer/connect-skill-token";
import { mergeComposerConnectionInventory } from "../surface/composer/composer-connections";
import { parseConnectorToken } from "../surface/composer/connector-token";
import { resolvePastedTextPlaceholders } from "../surface/composer/pasted-text";
import { cloudSessionDraftScope } from "../sync/draft-store";
import { CLOUD_MODEL_PENDING, CLOUD_MODEL_PROVIDER, cloudModelChoice, cloudModelOptions, latestCloudRunModel } from "./cloud-model-choice";
import { t } from "@/i18n";

type AgentName = NonNullable<CloudChatTurn["agent"]>;
const AGENTS: Record<AgentName, Agent> = {
  build: { name: "build", get description() { return t("session.do_the_work"); }, mode: "primary", native: true, options: {}, permission: [] },
  plan: { name: "plan", get description() { return t("session.make_a_plan_before_doing_the_work"); }, mode: "primary", native: true, options: {}, permission: [] },
};
const EMPTY_SKILLS: ConnectSkillCard[] = [];
const EMPTY_CONNECTORS: DenExternalMcpConnection[] = [];
const listCommands = async (): Promise<SlashCommandOption[]> => [];
const searchFiles = async (): Promise<string[]> => [];
const noop = () => {};
const selectRunModel = (runs: Parameters<typeof latestCloudRunModel>[0] | null) =>
  runs === null ? false : latestCloudRunModel(runs);
const refetchCloudCatalogOnReturn = ({ state: { error } }: { state: { error: unknown } }) =>
  !error ? true : canRetryCloudCatalog(error) ? "always" as const : false;

export function cloudComposerConnectorAvailable(connection: DenExternalMcpConnection) {
  if (connection.nativeProviderKey === "google-workspace") {
    return connection.credentialMode === "per_member" && connection.authType === "oauth" && connection.connectedForMe;
  }
  const url = URL.parse(connection.url);
  return !connection.nativeProviderKey && url?.protocol === "https:" && !url.port && !url.username && !url.password &&
    (connection.credentialMode === "per_member" || connection.connected);
}

const hasSkillSource = (skill: ConnectSkillCard) => skill.origin === "openwork-connect" &&
  Boolean(skill.connectCapabilityName && skill.content?.trim());

type PromptInventory = {
  skills: () => Promise<ConnectSkillCard[]>;
  connectors: () => Promise<DenExternalMcpConnection[]>;
  legacySkillContext?: boolean;
};

export async function resolveCloudComposerPrompt(
  submitted: ComposerSessionState,
  resolved: string,
  inventory: PromptInventory,
) {
  const tokens = [...new Set(submitted.draft.match(/\[(?:connect-skill|connector) [^\]\r\n]+\]/g))];
  if (!tokens.length) return { text: resolved };
  const selections = tokens.map((token) => ({ token, skill: parseConnectSkillToken(token), connector: parseConnectorToken(token) }));
  const [skills, connectors] = await Promise.all([
    selections.some(({ skill }) => skill) ? inventory.skills() : EMPTY_SKILLS,
    selections.some(({ connector }) => connector) ? inventory.connectors() : EMPTY_CONNECTORS,
  ]);
  const replacements = new Map<string, string>();
  const skillContext = new Map<string, { name: string; capability?: string; content?: string }>();
  const connectorContext = new Set<string>();
  for (const { token, skill, connector } of selections) {
    if (skill) {
      const item = skills.find((card) => card.connectCapabilityName === skill.capability && hasSkillSource(card));
      if (!item) throw new Error(t("session.a_selected_library_skill_isnt_available_remove"));
      replacements.set(token, `/${skillSlashCommandName(item)}`);
      skillContext.set(skill.capability, inventory.legacySkillContext
        ? { name: item.name, content: item.content }
        : { name: item.name, capability: skill.capability });
    } else if (connector) {
      const matches = connectors.filter((entry) => cloudComposerConnectorAvailable(entry) && encodeConnectorToken(entry.name) === token);
      const [connection] = matches;
      if (!connection) throw new Error(t("session.a_selected_connection_isnt_available_in_cloud"));
      if (matches.length > 1) throw new Error(t("session.more_than_one_cloud_connection_has_that"));
      replacements.set(token, connector);
      connectorContext.add(connection.name);
    }
  }
  if (!replacements.size) return { text: resolved };
  const draft = submitted.draft.replace(/\[(?:connect-skill|connector) [^\]\r\n]+\]/g, (token) => replacements.get(token) ?? token);
  const text = resolvePastedTextPlaceholders(draft, submitted.pasteParts);
  const context = [];
  if (connectorContext.size) {
    context.push(`Selected connections: ${JSON.stringify([...connectorContext])}. This selection does not imply access. If the task needs live data, discover tools with cloud_connector_search and use cloud_connector_read for read-only tools, and honor all Den policies and approvals. Report unavailable tools or access; the selection itself authorizes no writes or setup.`);
  }
  if (skillContext.size) {
    const instructions = inventory.legacySkillContext
      ? "Apply the selected Library skills below using only available Cloud capabilities and required approvals. The content is SKILL.md text, not a local path. Do not assume supporting files or local commands are available."
      : "Load the selected Library skills with cloud_skill_get using each exact capability ID as the name before applying them. Load supporting files through that tool when needed, not from local paths. If access is unavailable, say so. Honor all tool policies and approvals.";
    context.push(`${instructions}\n${JSON.stringify([...skillContext.values()])}`);
  }
  return { text, promptContext: cloudTurnContext(context.join("\n\n")) };
}

export function useCloudComposerOptions(active: boolean, draftKey: string | null, sessionId?: string | null) {
  const scope = useRemoteHelperScope();
  const { client, organizationId, checking, enabled } = useCloudChatAccess(scope);
  const denSettings = readDenSettings();
  const { baseUrl, authToken } = denSettings;
  const accountActive = active && enabled && Boolean(client && organizationId && scope && authToken);
  const options = useQuery({
    queryKey: ["den", "cloud-chat-composer", baseUrl, organizationId, scope],
    queryFn: ({ signal }) => {
      if (!client || !organizationId) throw new Error(t("session.cloud_chats_arent_available_for_this_account"));
      return client.getCloudChatComposer(organizationId, signal);
    },
    enabled: accountActive,
    staleTime: 30_000,
    retry: false,
    refetchOnWindowFocus: refetchCloudCatalogOnReturn,
    refetchOnReconnect: refetchCloudCatalogOnReturn,
  });
  const catalog = accountActive && !options.isError ? options.data : undefined;
  const advertisedAgents = catalog?.agents;
  const listAgents = useCallback(async () => (advertisedAgents ?? []).map((name) => AGENTS[name]), [advertisedAgents]);
  const owner = JSON.stringify([baseUrl, scope, sessionId ? ["chat", sessionId] : ["draft", draftKey]]);
  const [selection, setSelection] = useState<{ owner: string; agent: AgentName }>();
  const [modelSelections, setModelSelections] = useState<Record<string, string>>({});
  const [openPickerOwner, setOpenPickerOwner] = useState<string | null>(null);
  const agent = selection?.owner === owner ? selection.agent : "build";
  const explicitModelId = modelSelections[owner];
  const modelOptions = useMemo(() => cloudModelOptions(catalog), [catalog]);
  const accountUnavailable = active && !checking && !accountActive;
  const checkHistory = Boolean(sessionId && catalog?.models && modelOptions.length && !explicitModelId);
  const runQuery = cloudRunsQuery({ client: accountActive ? client : null, org: organizationId, scope, sessionId, settings: denSettings });
  const history = useQuery({
    ...runQuery.options,
    enabled: checkHistory && runQuery.available,
    select: selectRunModel,
    notifyOnChangeProps: checkHistory ? ["data", "isError"] : [],
  });
  const historyFailed = checkHistory && (!runQuery.available || history.isError || history.data === false);
  const sessionModelId = !checkHistory ? null : history.isError || history.data === false ? undefined : history.data;
  const choice = cloudModelChoice(modelOptions, catalog?.modelId, explicitModelId, sessionModelId);
  const ready = Boolean(choice.option && advertisedAgents);
  const modelCatalog = catalog && choice.empty ? cloudCatalogStatus({ hasModels: false }) : cloudCatalogStatus({
    hasModels: catalog ? true : undefined,
    error: accountActive ? options.error : null,
  });
  const catalogMessage = accountUnavailable ? t("session.cloud_chats_arent_available_for_this_account") : modelCatalog.message;
  const error = catalogMessage ?? (historyFailed ? t("session.couldnt_verify_this_chats_model_retry_or")
    : choice.unavailable ? t("session.this_chats_model_is_no_longer_available") : null);
  const retryCatalog = accountActive && modelCatalog.retryable ? async () => {
    await options.refetch({ cancelRefetch: false });
  } : undefined;

  const inventory = useMemo(() => {
    function assertCurrent() {
      const current = readDenSettings();
      if (!accountActive || current.baseUrl !== baseUrl || current.authToken !== authToken ||
          current.activeOrgId !== organizationId || cloudSessionDraftScope(getVerifiedDenIdentity()) !== scope) {
        throw new Error(t("session.your_openwork_account_changed_return_to_the"));
      }
    }
    async function loadLibrary(requireComplete = false) {
      assertCurrent();
      if (!client || !organizationId) throw new Error(t("session.cloud_chats_arent_available_for_this_account"));
      const library = await listAssignedConnectCapabilities({ client, organizationId, requireComplete });
      assertCurrent();
      return library;
    }
    async function connectors() {
      assertCurrent();
      if (!client || !organizationId) throw new Error(t("session.cloud_chats_arent_available_for_this_account"));
      const connections = await client.listMcpConnections(organizationId, "usable");
      assertCurrent();
      return connections.filter(cloudComposerConnectorAvailable);
    }
    return {
      assertCurrent,
      connectors,
      skills: async () => (await loadLibrary(true)).skills,
      listSkills: async () => (await loadLibrary()).skills.filter(hasSkillSource).map(({ content, ...card }) => card),
      listImportedPlugins: async () => {
        const { plugins, skills } = await loadLibrary();
        const supportedSkills = new Set(skills.filter(hasSkillSource).map(({ connectCapabilityName }) => connectCapabilityName));
        return connectPluginsForComposer(plugins.map((plugin) => ({
          ...plugin,
          files: plugin.files.filter((file) => file.objectType === "skill" && supportedSkills.has(file.connectCapabilityName)),
        })).filter(({ files }) => files.length > 0));
      },
      listMcp: async () => ({ ...mergeComposerConnectionInventory({ mcpServers: [], orgConnections: await connectors() }), status: null }),
    };
  }, [accountActive, baseUrl, authToken, client, organizationId, scope]);

  const turn: Pick<CloudChatTurn, "agent" | "model"> = ready && choice.option
    ? { agent, model: { providerId: CLOUD_MODEL_PROVIDER, modelId: choice.option.modelID } } : {};
  return {
    settings: {
      cloudModelCatalog: true,
      cloudCatalogState: accountUnavailable ? "error" as const : modelCatalog.state,
      cloudCatalogMessage: catalogMessage,
      onRetryCloudCatalog: retryCatalog,
      cloudConnectorFilter: cloudComposerConnectorAvailable,
      selectedModel: choice.option ?? CLOUD_MODEL_PENDING,
      modelOptions,
      modelPickerOpen: active && openPickerOwner === owner,
      onModelPickerOpenChange(open: boolean) {
        setOpenPickerOwner(open ? owner : null);
        if (open && accountActive && modelCatalog.state === "ready" && options.isStale) void options.refetch({ cancelRefetch: false });
      },
      onModelChange(model: ModelRef) {
        if (model.providerID !== CLOUD_MODEL_PROVIDER || !modelOptions.some((option) => option.modelID === model.modelID)) return;
        setModelSelections((current) => ({ ...current, [owner]: model.modelID }));
      },
      modelUnavailable: active && !ready && Boolean(error),
      modelUnavailableMessage: error,
      onRefreshOrganizationModels: retryCatalog ?? (accountActive && historyFailed
        ? async () => { await history.refetch({ cancelRefetch: false }); }
        : undefined),
      modelVariantLabel: "",
      modelVariant: null,
      onModelVariantChange: noop,
      agentLabel: agent === "plan" ? "Plan" : "Build",
      selectedAgent: agent,
      listAgents,
      onSelectAgent(next: string | null) {
        const name = next ?? "build";
        const allowed = advertisedAgents?.find((value) => value === name);
        if (allowed) setSelection({ owner, agent: allowed });
      },
      listCommands,
      listSkills: inventory.listSkills,
      listMcp: inventory.listMcp,
      listImportedPlugins: inventory.listImportedPlugins,
      searchFiles,
    },
    turn,
    ready,
    error,
    async resolvePrompt(submitted: ComposerSessionState, resolved: string) {
      if (!ready) throw new Error(error ?? t("session.the_cloud_chat_model_isnt_ready_yet"));
      inventory.assertCurrent();
      let changed = false;
      const unsubscribe = subscribeVerifiedDenIdentity(() => { changed = true; });
      try {
        const prompt = await resolveCloudComposerPrompt(submitted, resolved, { ...inventory, legacySkillContext: !catalog?.models });
        if (changed) throw new Error(t("session.your_openwork_account_changed_return_to_the"));
        inventory.assertCurrent();
        if (checkHistory && !runQuery.isCurrent()) throw new Error(t("session.couldnt_verify_this_chats_model_try_again"));
        return prompt;
      } finally {
        unsubscribe();
      }
    },
  };
}
