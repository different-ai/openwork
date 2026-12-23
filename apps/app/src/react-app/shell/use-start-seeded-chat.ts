import { useCallback } from "react";
import { useNavigate } from "react-router";

import { setPendingChatSeed } from "../domains/session/chat/pending-chat-seed";
import { readActiveWorkspaceId } from "./session-memory";
import { workspaceSessionRoute } from "./workspace-routes";

export function useStartSeededChat() {
  const navigate = useNavigate();
  return useCallback((draft: string, agent?: string) => {
    setPendingChatSeed(draft, agent);
    const workspaceId = readActiveWorkspaceId();
    navigate(workspaceId ? workspaceSessionRoute(workspaceId) : "/session");
  }, [navigate]);
}
