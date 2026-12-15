import { useCallback, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Agent } from "@opencode-ai/sdk/v2/client";
import type { CloudChatTurn } from "@openwork/types/den/remote-sessions";
import { reviewedReadHosts } from "@openwork/types/den/workbot-proactive";

import { readDenSettings, type DenExternalMcpConnection } from "@/app/lib/den";
import type { ModelOption, ModelRef, SlashCommandOption } from "@/app/types";
import { encodeConnectorToken, skillSlashCommandName } from "@/react-app/kernel/capability-draft";
import { getVerifiedDenIdentity, subscribeVerifiedDenIdentity } from "@/react-app/kernel/den-auth-context";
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

type AgentName = NonNullable<CloudChatTurn["agent"]>;
const AGENTS: Record<AgentName, Agent> = {
  build: { name: "build", description: "Do the work", mode: "primary", native: true, options: {}, permission: [] },
  plan: { name: "plan", description: "Make a plan before doing the work", mode: "primary", native: true, options: {}, permission: [] },
};
const MODEL_PROVIDER = "openwork";
const MODEL_PENDING: ModelRef = { providerID: MODEL_PROVIDER, modelID: "" };
const EMPTY_MODEL_OPTIONS: ModelOption[] = [];
const EMPTY_SKILLS: ConnectSkillCard[] = [];
const EMPTY_CONNECTORS: DenExternalMcpConnection[] = [];
const listCommands = async (): Promise<SlashCommandOption[]> => [];
const searchFiles = async (): Promise<string[]> => [];
const noop = () => {};

export function cloudComposerConnectorAvailable(connection: DenExternalMcpConnection) {
  const url = URL.parse(connection.url);
  return !connection.nativeProviderKey && connection.credentialMode === "per_member" &&
    url?.protocol === "https:" && !url.port && !url.username && !url.password && Object.values(reviewedReadHosts).some(host => host === url.hostname);
}

type PromptInventory = {
  skills: () => Promise<ConnectSkillCard[]>;
  connectors: () => Promise<DenExternalMcpConnection[]>;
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
  const skillContext = new Map<string, [string, string]>();
  const connectorContext = new Set<string>();
  for (const { token, skill, connector } of selections) {
    if (skill) {
      const item = skills.find(({ connectCapabilityName, origin }) => origin === "openwork-connect" && connectCapabilityName === skill.capability);
      if (!item?.content?.trim()) throw new Error("A selected Library skill isn’t available. Remove it and try again.");
      replacements.set(token, `/${skillSlashCommandName(item)}`);
      skillContext.set(skill.capability, [item.name, item.content]);
    } else if (connector) {
      if (!connectors.some((entry) => cloudComposerConnectorAvailable(entry) && encodeConnectorToken(entry.name) === token)) {
        throw new Error("A selected connection isn’t available in Cloud. Remove it and try again.");
      }
      replacements.set(token, connector);
      connectorContext.add(connector);
    }
  }
  if (!replacements.size) return { text: resolved };
  const draft = submitted.draft.replace(/\[(?:connect-skill|connector) [^\]\r\n]+\]/g, (token) => replacements.get(token) ?? token);
  const text = resolvePastedTextPlaceholders(draft, submitted.pasteParts);
  const context = [];
  if (connectorContext.size) {
    context.push(`Selected connections: ${JSON.stringify([...connectorContext])}. This selection does not imply access. If the task needs live data, use cloud_connector_search and cloud_connector_read for reviewed read-only tools. Honor all approvals and report unavailable access or unsupported writes. No connection setup or writes are authorized by the selection.`);
  }
  if (skillContext.size) {
    context.push(`Apply the selected Library skills below to the request using only Cloud capabilities and required approvals. The values are skill names and their SKILL.md text, not local paths. Do not assume supporting files or local commands are available.\n${JSON.stringify([...skillContext.values()])}`);
  }
  const promptContext = context.join("\n\n");
  if (promptContext.length > 100_000) throw new Error("The selected skills are too large. Select fewer skills and try again.");
  return { text, promptContext };
}

export function useCloudComposerOptions(active: boolean, draftKey: string | null) {
  const scope = useRemoteHelperScope();
  const { client, organizationId, checking, enabled } = useCloudChatAccess(scope);
  const { baseUrl, authToken } = readDenSettings();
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
  });
  const modelId = accountActive && !options.isError ? options.data?.modelId : undefined;
  const advertisedAgents = modelId ? options.data?.agents : undefined;
  const listAgents = useCallback(async () => (advertisedAgents ?? []).map((name) => AGENTS[name]), [advertisedAgents]);
  const ready = Boolean(modelId && advertisedAgents);
  const error = !active || checking ? null : !accountActive
    ? "Cloud chats aren’t available for this account."
    : options.isError ? "Couldn’t load the Cloud chat model." : null;

  const owner = JSON.stringify([baseUrl, scope, draftKey]);
  const [selection, setSelection] = useState<{ owner: string; agent: AgentName }>();
  const [openPickerOwner, setOpenPickerOwner] = useState<string | null>(null);
  const agent = selection?.owner === owner ? selection.agent : "build";
  const modelOptions = useMemo((): ModelOption[] => modelId ? [{
    providerID: MODEL_PROVIDER,
    modelID: modelId,
    title: modelId,
    behaviorTitle: "",
    behaviorLabel: "",
    behaviorDescription: "",
    behaviorValue: null,
    isFree: false,
    source: "cloud",
  }] : EMPTY_MODEL_OPTIONS, [modelId]);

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
      listSkills: async () => (await loadLibrary()).skills.filter((skill) => Boolean(skill.content?.trim()))
        .map(({ content, ...card }) => card),
      listImportedPlugins: async () => {
        const { plugins, skills } = await loadLibrary();
        const supportedSkills = new Set(skills.filter(({ content }) => content?.trim()).map(({ connectCapabilityName }) => connectCapabilityName));
        return connectPluginsForComposer(plugins.map((plugin) => ({
          ...plugin,
          files: plugin.files.filter((file) => file.objectType === "skill" && supportedSkills.has(file.connectCapabilityName)),
        })).filter(({ files }) => files.length > 0));
      },
      listMcp: async () => ({ ...mergeComposerConnectionInventory({ mcpServers: [], orgConnections: await connectors() }), status: null }),
    };
  }, [accountActive, baseUrl, authToken, client, organizationId, scope]);

  const turn: Pick<CloudChatTurn, "agent" | "model"> = ready && modelId
    ? { agent, model: { providerId: MODEL_PROVIDER, modelId } } : {};
  return {
    settings: {
      cloudModelCatalog: true,
      cloudConnectorFilter: cloudComposerConnectorAvailable,
      selectedModel: modelOptions[0] ?? MODEL_PENDING,
      modelOptions,
      modelPickerOpen: active && openPickerOwner === owner,
      onModelPickerOpenChange(open: boolean) {
        setOpenPickerOwner(open ? owner : null);
        if (open && accountActive && options.isError) void options.refetch();
      },
      onModelChange: noop,
      modelUnavailable: active && !ready && Boolean(error),
      modelUnavailableMessage: error,
      onRefreshOrganizationModels: accountActive && options.isError
        ? async () => { await options.refetch(); } : undefined,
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
        const prompt = await resolveCloudComposerPrompt(submitted, resolved, inventory);
        if (changed) throw new Error("Your OpenWork account changed. Return to the original account to retry.");
        inventory.assertCurrent();
        return prompt;
      } finally {
        unsubscribe();
      }
    },
  };
}
