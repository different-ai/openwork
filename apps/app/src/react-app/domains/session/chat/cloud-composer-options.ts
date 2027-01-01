import { useCallback, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Agent } from "@opencode-ai/sdk/v2/client";
import type { CloudChatTurn } from "@openwork/types/den/remote-sessions";
import { chatStartMessage } from "@/react-app/kernel/chat-defaults";

import { readDenSettings, type DenExternalMcpConnection } from "@/app/lib/den";
import type { ModelRef, SlashCommandOption } from "@/app/types";
import { encodeConnectorToken, skillSlashCommandName } from "@/react-app/kernel/capability-draft";
import { cloudTurnContext } from "@/react-app/kernel/cloud-chat-send";
import { getVerifiedDenIdentity, subscribeVerifiedDenIdentity } from "@/react-app/kernel/den-auth-context";
import { canRetryCloudCatalog, cloudCatalogStatus, isCloudCatalogOutage } from "@/react-app/kernel/cloud-catalog-state";
import { cloudRunsQuery } from "../remote-threads/cloud-runs-query";
import { useRemoteHelperScope } from "../remote-threads/use-remote-helper-scope";
import { useCloudChatAccess } from "../status/use-desktop-feature";
import type { ComposerSessionState } from "../surface/composer-state-store";
import {
  connectPluginsForComposer,
  listAssignedConnectCapabilities,
  type ConnectSkillCard,
} from "../surface/connect-capability-inventory";
import { readExtensionItem } from "@/react-app/kernel/modules/extension-items";
import { extensionItemPrompt, extensionItemText, parseExtensionItemToken } from "../surface/composer/extension-item-token";
import { parseConnectSkillToken } from "../surface/composer/connect-skill-token";
import { mergeComposerConnectionInventory } from "../surface/composer/composer-connections";
import { parseConnectorToken } from "../surface/composer/connector-token";
import { resolvePastedTextPlaceholders } from "../surface/composer/pasted-text";
import { cloudSessionDraftScope } from "../sync/draft-store";
import { CLOUD_MODEL_PENDING, CLOUD_MODEL_PROVIDER, cloudModelChoice, cloudModelOptions, latestCloudRunModel } from "./cloud-model-choice";

type AgentName = NonNullable<CloudChatTurn["agent"]>;
const AGENTS: Record<AgentName, Agent> = {
  build: { name: "build", description: "Do the work", mode: "primary", native: true, options: {}, permission: [] },
  plan: { name: "plan", description: "Make a plan before doing the work", mode: "primary", native: true, options: {}, permission: [] },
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
  const tokens = [...new Set(submitted.draft.match(/\[(?:connect-skill|connector|extension-item) [^\]\r\n]+\]/g))];
  if (!tokens.length) return { text: resolved };
  const selections = tokens.map((token) => ({ token, skill: parseConnectSkillToken(token), connector: parseConnectorToken(token), item: parseExtensionItemToken(token) }));
  const [skills, connectors] = await Promise.all([
    selections.some(({ skill }) => skill) ? inventory.skills() : EMPTY_SKILLS,
    selections.some(({ connector }) => connector) ? inventory.connectors() : EMPTY_CONNECTORS,
  ]);
  const replacements = new Map<string, string>();
  const skillContext = new Map<string, { name: string; capability?: string; content?: string }>();
  const connectorContext = new Set<string>();
  const itemContext: string[] = [];
  for (const { token, skill, connector, item: extensionItem } of selections) {
    if (extensionItem) {
      replacements.set(token, extensionItemText(extensionItem));
      itemContext.push(`${extensionItemPrompt(extensionItem)}\n${await readExtensionItem(extensionItem)}`);
    } else if (skill) {
      const item = skills.find((card) => card.connectCapabilityName === skill.capability && hasSkillSource(card));
      if (!item) throw new Error("A selected Library skill isn’t available. Remove it and try again.");
      replacements.set(token, `/${skillSlashCommandName(item)}`);
      skillContext.set(skill.capability, inventory.legacySkillContext
        ? { name: item.name, content: item.content }
        : { name: item.name, capability: skill.capability });
    } else if (connector) {
      const matches = connectors.filter((entry) => cloudComposerConnectorAvailable(entry) && encodeConnectorToken(entry.name) === token);
      const [connection] = matches;
      if (!connection) throw new Error("A selected connection isn’t available in Cloud. Remove it and try again.");
      if (matches.length > 1) throw new Error("More than one Cloud connection has that name. Remove the selection and try again.");
      replacements.set(token, connector);
      connectorContext.add(connection.name);
    }
  }
  if (!replacements.size) return { text: resolved };
  const draft = submitted.draft.replace(/\[(?:connect-skill|connector|extension-item) [^\]\r\n]+\]/g, (token) => replacements.get(token) ?? token);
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
  context.push(...itemContext);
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
      if (!client || !organizationId) throw new Error("Cloud chats aren’t available for this account.");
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
  const useStoredModel = Boolean(accountActive && sessionId && isCloudCatalogOutage(options.error));
  const ready = useStoredModel || Boolean(choice.option && advertisedAgents);
  const modelCatalog = catalog && choice.empty ? cloudCatalogStatus({ hasModels: false }) : cloudCatalogStatus({
    hasModels: catalog ? true : undefined,
    error: accountActive ? options.error : null,
  });
  const catalogMessage = accountUnavailable ? "Cloud chats aren’t available for this account." : modelCatalog.message;
  const error = useStoredModel ? null : catalogMessage ?? (historyFailed ? "Couldn’t verify this chat’s model. Retry or choose another model."
    : choice.unavailable ? catalog?.start?.locked && !sessionId && !explicitModelId
      ? "The locked default is unavailable. Change model for this chat."
      : "This chat’s model is unavailable. Change model for this chat." : null);
  const retryCatalog = accountActive && modelCatalog.retryable ? async () => {
    await options.refetch({ cancelRefetch: false });
  } : undefined;

  const inventory = useMemo(() => {
    function assertCurrent() {
      const current = readDenSettings();
      if (!accountActive || current.baseUrl !== baseUrl || current.authToken !== authToken ||
          current.activeOrgId !== organizationId || cloudSessionDraftScope(getVerifiedDenIdentity()) !== scope) {
        throw new Error("Your OpenWork account changed. Return to the original account to retry.");
      }
    }
    async function loadLibrary(requireComplete = false) {
      assertCurrent();
      if (!client || !organizationId) throw new Error("Cloud chats aren’t available for this account.");
      const library = await listAssignedConnectCapabilities({ client, organizationId, requireComplete });
      assertCurrent();
      return library;
    }
    async function connectors() {
      assertCurrent();
      if (!client || !organizationId) throw new Error("Cloud chats aren’t available for this account.");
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

  const turnModelId = useStoredModel ? explicitModelId : choice.option?.modelID;
  const turn: Pick<CloudChatTurn, "agent" | "model"> = ready
    ? { agent, ...(turnModelId ? { model: { providerId: CLOUD_MODEL_PROVIDER, modelId: turnModelId } } : {}) } : {};
  return {
    settings: {
      cloudModelCatalog: true,
      cloudCatalogState: accountUnavailable ? "error" as const : modelCatalog.state,
      cloudCatalogMessage: catalogMessage,
      cloudCatalogOutage: useStoredModel,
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
      modelNotice: chatStartMessage(!explicitModelId && !sessionId && catalog?.start
        ? { ...catalog.start, model: choice.option ?? null, variant: null } : undefined, choice.option),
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
      if (!ready) throw new Error(error ?? "The Cloud chat model isn’t ready yet. Try again in a moment.");
      inventory.assertCurrent();
      let changed = false;
      const unsubscribe = subscribeVerifiedDenIdentity(() => { changed = true; });
      try {
        const prompt = await resolveCloudComposerPrompt(submitted, resolved, { ...inventory, legacySkillContext: !useStoredModel && !catalog?.models });
        if (changed) throw new Error("Your OpenWork account changed. Return to the original account to retry.");
        inventory.assertCurrent();
        if (checkHistory && !runQuery.isCurrent()) throw new Error("Couldn’t verify this chat’s model. Try again.");
        return prompt;
      } finally {
        unsubscribe();
      }
    },
  };
}
