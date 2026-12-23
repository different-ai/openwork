import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import type { WorkspaceWire } from "@openwork/types/workspace";
import { markFeatureUsed, readDenSettings } from "@/app/lib/den";
import type { OpenworkServerClient } from "@/app/lib/openwork-server";
import { canCreateWorkspaces } from "@/app/lib/workspace-creation-policy";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { useDenAuth } from "../domains/cloud/den-auth-provider";
import { useCheckDesktopRestriction } from "../domains/cloud/desktop-config-provider";
import { useDesktopFeature } from "../domains/session/status/use-desktop-feature";
import { resolveSessionDraftScope } from "../domains/session/sync/draft-store";
import { projectLayout, projectListChoice, recentChatOptions, type LayoutChoice, type ChatProjects, type RecentChatOptions } from "../domains/session/sidebar/chat-projects";
import type { ChatGroupControls } from "../domains/session/sidebar/chat-groups";

const changed = "openwork:chat-layout";
function subscribe(listener: () => void) {
  window.addEventListener(changed, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(changed, listener);
    window.removeEventListener("storage", listener);
  };
}

function readStorage(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function readChoice(key: string): LayoutChoice {
  const choice = readStorage(key);
  return choice === "classic" || choice === "projects" ? choice : null;
}

function saveChoice(key: string, choice: string) {
  try {
    localStorage.setItem(key, choice);
    window.dispatchEvent(new Event(changed));
    return true;
  } catch {
    toast.error("Couldn’t save the sidebar preference. Allow local storage and try again.");
    return false;
  }
}

export function useChatProjects(workspaces: readonly WorkspaceWire[], client: OpenworkServerClient | null, refresh: (options: { supersede: boolean }) => Promise<void>): ChatProjects {
  const flag = useDesktopFeature("chatAndProjects");
  const restricted = useCheckDesktopRestriction()({ restriction: "allowMultipleWorkspaces" });
  const scope = resolveSessionDraftScope({
    hasCloudCredential: Boolean(readDenSettings().authToken?.trim()),
    verifiedIdentity: useDenAuth().verifiedIdentity,
  });
  const available = flag && !!scope && canCreateWorkspaces();
  const key = `openwork.chat-layout.v1:${scope}`;
  const listKey = `openwork.project-list.v1:${scope}`;
  const initial = projectLayout(available, null, workspaces);
  const subscribeToChoice = useCallback((listener: () => void) => {
    if (initial.active && !readChoice(key)) {
      if (!readStorage(listKey)) saveChoice(listKey, JSON.stringify(projectListChoice(null, null)));
      saveChoice(key, "projects");
    }
    return subscribe(listener);
  }, [initial.active, key, listKey]);
  const choice = useSyncExternalStore(subscribeToChoice, () => readChoice(key), () => null);
  const rawList = useSyncExternalStore(subscribe, () => available ? readStorage(listKey) : null, () => null);
  const list = projectListChoice(rawList, choice);
  const { homeId, ambiguous, active } = projectLayout(available, choice, workspaces);
  const hideRuns = useDesktopFeature("onboardingImprovement");
  const recentKey = active && scope ? `openwork.recent-chats.v1:${scope}` : null;
  const raw = useSyncExternalStore(subscribe, () => recentKey ? readStorage(recentKey) : null, () => null);
  const recent = useMemo(() => recentKey ? {
    ...recentChatOptions(raw, hideRuns),
    update: (patch: Partial<RecentChatOptions>) => {
      const next = { ...recentChatOptions(readStorage(recentKey), hideRuns), ...patch };
      if (saveChoice(recentKey, JSON.stringify(next))) markFeatureUsed("chatAndProjects");
    },
  } : undefined, [recentKey, raw, hideRuns]);
  const [selection, setSelection] = useState<Pick<ChatGroupControls, "scope" | "targets"> | null>(null);
  if (selection && (!active || selection.scope !== scope)) setSelection(null);
  const chatGroups = useMemo(() => active && scope ? {
    scope, homeId, targets: selection?.scope === scope ? selection.targets : null,
    select: (targets: ChatGroupControls["targets"]) => setSelection(targets ? { scope, targets } : null),
  } : undefined, [active, scope, homeId, selection]);
  const blocked = restricted && !homeId && workspaces.length > 0;
  const [busy, setBusy] = useState(false);

  async function switchLayout(enable: boolean) {
    if (!available || busy) return;
    if (!enable) {
      if (choice === "projects" && !readStorage(listKey)) saveChoice(listKey, JSON.stringify(list));
      saveChoice(key, "classic");
      return;
    }
    setBusy(true);
    try {
      if (ambiguous) throw new Error("Multiple chat locations are connected. Check your folders in Classic.");
      if (!homeId) {
        if (blocked) throw new Error(t("projects.restricted"));
        if (!client) throw new Error("Reconnect to OpenWork and try again.");
        const result = await client.createLocalWorkspace({ chatHome: true });
        if (!result.workspaces.some((item) => item.chatHome && item.id === result.activeId)) {
          throw new Error("Update the OpenWork server before switching to Projects.");
        }
        await refresh({ supersede: true });
      }
      if (!saveChoice(listKey, JSON.stringify(list)) || !saveChoice(key, "projects")) return;
      markFeatureUsed("chatAndProjects");
      toast.success(t("projects.enabled"), {
        action: { label: t("common.undo"), onClick: () => { saveChoice(key, "classic"); } },
      });
    } catch (error) {
      toast.error(t("projects.setup_failed"), { description: error instanceof Error ? error.message : "Reconnect and try again." });
    } finally {
      setBusy(false);
    }
  }
  return { available: available && (!blocked || active), active, homeId, chatGroups, recent, busy,
    list, setList: next => { if (active) saveChoice(listKey, JSON.stringify(next)); },
    offer: available && !blocked && !active && !choice, switchLayout };
}
