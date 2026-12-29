import { useQuery, useQueryClient } from "@tanstack/react-query";
import { composeNativeSessionHistory } from "@/app/lib/opencode-session-native";
import { sessionHistoryIdentity, warmOpeningSessionHistories } from "./session-history";
import { HISTORY_RETENTION_MS } from "./session-history-pages";

const WARM_CONVERSATIONS = 100;

type WarmSession = { id: string; parentID?: string; time: { updated: number; archived?: number } };

export type ConversationRuntime = {
  opencodeBaseUrl: string;
  runtimeWorkspaceId: string;
  token: string;
  sessions: readonly WarmSession[];
};

const newestBySessions = new WeakMap<readonly WarmSession[], readonly WarmSession[]>();

function newestSessions(sessions: readonly WarmSession[]) {
  const known = newestBySessions.get(sessions);
  if (known) return known;
  const newest = sessions.filter((session) => !session.parentID && !session.time.archived)
    .toSorted((left, right) => right.time.updated - left.time.updated).slice(0, WARM_CONVERSATIONS);
  newestBySessions.set(sessions, newest);
  return newest;
}

export function recentConversations(runtimes: readonly ConversationRuntime[]) {
  return runtimes.flatMap(({ sessions, ...runtime }) => newestSessions(sessions)
    .map((session) => ({ ...runtime, sessionId: session.id, updated: session.time.updated })))
    .toSorted((left, right) => right.updated - left.updated)
    .slice(0, WARM_CONVERSATIONS);
}

export function useWarmRecentConversations(input: {
  enabled: boolean;
  draftScope: string | null;
  runtimes: readonly ConversationRuntime[];
}) {
  const client = useQueryClient();
  const recent = input.enabled ? recentConversations(input.runtimes) : [];
  const identity = recent.map(({ opencodeBaseUrl, sessionId }) => `${opencodeBaseUrl} ${sessionId}`).toSorted();
  useQuery({
    queryKey: ["warm-recent-conversations", input.draftScope, identity],
    queryFn: async ({ signal }) => {
      await warmOpeningSessionHistories(client, recent.map(({ sessionId, token, updated, ...runtime }) => ({
        updated,
        input: {
          ...sessionHistoryIdentity({ draftScope: input.draftScope, sessionId, ...runtime }),
          sessionId,
          authToken: token,
          readSnapshot: (readSignal, window) => composeNativeSessionHistory(
            { opencodeBaseUrl: runtime.opencodeBaseUrl, token }, sessionId, { ...window, signal: readSignal },
          ),
        },
      })), signal);
      return null;
    },
    enabled: recent.length > 0,
    staleTime: HISTORY_RETENTION_MS / 2,
    refetchInterval: HISTORY_RETENTION_MS / 2,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}
