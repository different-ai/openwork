import { useMemo, type ComponentType } from "react";
import { TextComposerSlot, type TextComposerProps } from "@/react-app/kernel/text-composer-slot";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import type { DenClient } from "@/app/lib/den";

import { readOrgFeatureSnapshot } from "@/react-app/infra/org-feature-query";
import type { SessionExtensions } from "@/react-app/kernel/session-extensions";
import {
  ORG_FEATURE_STALE_MS,
  orgFeatureRefetchInterval,
  useOrgFeatureInvalidation,
} from "@/react-app/infra/org-feature-polling";
import { t } from "@/i18n";

import { AgentStandingChat } from "./agent-standing-chat";
import { standingChatFeature, standingChatMode, type StandingChatFeature } from "./agent-chat-mode";
import { agentChatFor, agentChatKey, agentChatsInScope, isStandingChat, useAgentChatStore } from "./agent-chat-store";
import { AgentGreeting } from "./agent-greeting";
import { AgentHeaderTitle } from "./agent-header";
import { AgentPanel } from "./agent-panel";
import { AgentSidePane } from "./agent-side-pane";
import { AgentProposalCard } from "./agent-proposal-card";
import { AgentSidebarSection } from "./agent-sidebar-section";
import { couldNotReachCloud, saveAgentData, useSavedAgentData } from "./agent-saved-data";
import { AgentTranscriptFooter } from "./agent-transcript-footer";
import type { AgentScope, AgentsRuntime } from "./agents-runtime";
import { useAgentListQuery } from "./use-agents";

const NO_SESSION_IDS: ReadonlySet<string> = new Set();
const NO_PLACEHOLDERS: ReadonlyMap<string, string> = new Map();

const COMPONENTS = {
  SidebarSection: AgentSidebarSection,
  HeaderTitle: AgentHeaderTitle,
  Greeting: AgentGreeting,
  ProposalCard: AgentProposalCard,
  TranscriptFooter: AgentTranscriptFooter,
  Panel: AgentPanel,
};

const savedFeaturesSchema = z.record(z.string(), z.boolean());

const PERSONAL_AGENT_FEATURES_QUERY_PREFIX = ["den", "personal-agent-features"] as const;

export function agentFeatureSnapshotKey(scope: AgentScope | null) {
  return ["den", "personal-agent-features", scope?.denBaseUrl, scope?.organizationId, scope?.principal];
}

export function useStandingChatFeature(scope: AgentScope | null, client: DenClient | null): StandingChatFeature {
  useOrgFeatureInvalidation(PERSONAL_AGENT_FEATURES_QUERY_PREFIX);
  const queryKey = agentFeatureSnapshotKey(scope);
  useSavedAgentData(queryKey, savedFeaturesSchema, Boolean(scope && client));
  const snapshot = useQuery({
    queryKey,
    queryFn: async () => {
      if (!scope || !client) throw new Error(t("common.organization_is_not_ready"));
      const features = await readOrgFeatureSnapshot(client, scope.organizationId);
      saveAgentData(queryKey, features);
      return features;
    },
    enabled: Boolean(scope && client),
    staleTime: ORG_FEATURE_STALE_MS,
    refetchInterval: orgFeatureRefetchInterval,
    refetchIntervalInBackground: false,
    retry: false,
  });
  const known = snapshot.isSuccess || (snapshot.data !== undefined && couldNotReachCloud(snapshot.error));
  return standingChatFeature(scope && client && known ? snapshot.data : undefined);
}

type AgentChatState = ReturnType<typeof useAgentChatStore.getState>;

export function agentSessionsWithSideView(chats: AgentChatState["chats"], sides: AgentChatState["sides"], scope: AgentScope, feature: StandingChatFeature): string[] {
  return agentChatsInScope(chats, scope)
    .filter((chat) => chat.agentId !== null
      && Boolean(sides[agentChatKey(scope, chat.agentId)]?.opened)
      && standingChatMode(chats, scope, chat.sessionId, feature) === "scoped")
    .map((chat) => chat.sessionId);
}

export function usePersonalAgentSessionExtensions(runtime: AgentsRuntime | null, feature: StandingChatFeature, textComposer: ComponentType<TextComposerProps>): SessionExtensions {
  const chats = useAgentChatStore((state) => state.chats);
  const agents = useAgentListQuery(runtime, true).data;
  const sides = useAgentChatStore((state) => state.sides);
  const sidePane = useMemo(() => {
    if (!runtime) return undefined;
    return {
      sessionIds: new Set(agentSessionsWithSideView(chats, sides, runtime, feature)),
      Pane: AgentSidePane,
      close: (sessionId: string) => {
        const agentId = agentChatFor(useAgentChatStore.getState().chats, runtime, sessionId)?.agentId;
        if (agentId) useAgentChatStore.getState().setSide(agentChatKey(runtime, agentId), { opened: null });
      },
    };
  }, [chats, feature, runtime, sides]);
  return useMemo(() => {
    const renderStandingChat = (sessionId: string) => {
      const mode = standingChatMode(chats, runtime, sessionId, feature);
      return mode === "workspace" ? null : (
        <TextComposerSlot.Provider key={sessionId} value={textComposer}>
          <AgentStandingChat sessionId={sessionId} locked={mode === "locked"} />
        </TextComposerSlot.Provider>
      );
    };
    if (!runtime) {
      return { ...COMPONENTS, renderStandingChat, proposalCards: false, ownedSessionIds: NO_SESSION_IDS, hiddenSidebarSessionIds: NO_SESSION_IDS, composerPlaceholders: NO_PLACEHOLDERS };
    }
    const owned = agentChatsInScope(chats, runtime);
    const activeAgents = (agents ?? []).filter((item) => item.agent.state === "active");
    const listed = agents ? new Set(activeAgents.map((item) => item.agent.id)) : null;
    const mentionableAgents = activeAgents
      .filter((item) => item.listed !== false)
      .map((item) => ({
        id: item.agent.id,
        name: item.agent.name,
        routineCount: item.routineCount,
        paused: item.agent.pausedAt !== null,
      }));
    return {
      ...COMPONENTS,
      renderStandingChat,
      mentionableAgents,
      sessionAgents: new Map(owned.map((chat) => [chat.sessionId, {
        agentId: chat.agentId,
        name: activeAgents.find((item) => item.agent.id === chat.agentId)?.agent.name ?? chat.agentName ?? t("agents.new"),
      }])),
      sidePane,
      proposalCards: true,
      ownedSessionIds: new Set(owned.map((chat) => chat.sessionId)),
      hiddenSidebarSessionIds: new Set(owned
        .filter((chat) => chat.agentId === null || listed === null || listed.has(chat.agentId))
        .map((chat) => chat.sessionId)),
      composerPlaceholders: new Map(owned.map((chat) => [
        chat.sessionId,
        isStandingChat(chat)
          ? t("agents.placeholder_message", { name: chat.agentName ?? t("agents.new") })
          : chat.asked ? t("agents.placeholder_answer") : t("agents.placeholder_new"),
      ])),
    };
  }, [agents, chats, feature, runtime, sidePane, textComposer]);
}
