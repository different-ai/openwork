import type { PersonalAgentDetail, PersonalAgentRole } from "@openwork/types/den/personal-agents";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { PublicPart } from "@/react-app/kernel/modules/public-part";
import type { MenuAction } from "@/components/ui/action-menu-model";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { t } from "@/i18n";

import { agentChatsInScope, useAgentChatStore } from "./agent-chat-store";
import { canRenameAgent } from "./agent-rename";
import type { AgentsRuntime } from "./agents-runtime";
import { agentListKey, agentsQueryRoot } from "./use-agents";

export function canDeleteAgent(role: PersonalAgentRole): boolean {
  return role === "owner";
}

export function agentRowMenuActions(role: PersonalAgentRole, handlers: { onRename: () => void; onDelete: () => void }): MenuAction[] {
  const renamable = canRenameAgent(role);
  const deletable = canDeleteAgent(role);
  return [{
    type: "item",
    id: "rename-agent",
    label: t("agents.rename"),
    icon: <Pencil className="size-4" />,
    disabled: !renamable,
    disabledReason: renamable ? undefined : t("agents.rename_locked"),
    dataAttributes: { "data-agent-rename": true },
    onSelect: handlers.onRename,
  }, { type: "separator" }, {
    type: "item",
    id: "delete-agent",
    label: t("agents.delete"),
    icon: <Trash2 className="size-4" />,
    variant: "destructive",
    disabled: !deletable,
    disabledReason: deletable ? undefined : t("agents.delete_locked"),
    dataAttributes: { "data-agent-delete": true },
    onSelect: handlers.onDelete,
  }];
}

type DeleteInput = { runtime: AgentsRuntime; agentId: string; name: string };

export function useDeleteAgent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ runtime, agentId }: DeleteInput) => {
      await runtime.client.archivePersonalAgent(runtime.organizationId, agentId);
      queryClient.setQueryData<PersonalAgentDetail[]>(agentListKey(runtime), (items) => items?.filter((item) => item.agent.id !== agentId));
      const store = useAgentChatStore.getState();
      const chats = agentChatsInScope(store.chats, runtime).filter((chat) => chat.agentId === agentId);
      const wasOpen = chats.some((chat) => chat.sessionId === runtime.selectedSessionId);
      for (const chat of chats) store.forget(runtime, chat.sessionId);
      if (!wasOpen) return;
      const sessionId = await runtime.createSession(runtime.workspaceId);
      if (sessionId) runtime.openSession(runtime.workspaceId, sessionId);
    },
    onSuccess: (_data, { name }) => { toast.success(t("agents.deleted", { name })); },
    onError: () => { toast.error(t("agents.delete_failed")); },
    onSettled: (_data, _error, { runtime }) => queryClient.invalidateQueries({ queryKey: agentsQueryRoot(runtime) }),
  });
}

export function AgentDeleteDialog(props: {
  open: boolean;
  name: string;
  busy: boolean;
  onClose: () => void;
  onDelete: () => void;
}) {
  return (
    <AlertDialog open={props.open} onOpenChange={(open) => { if (!open) props.onClose(); }}>
      <AlertDialogContent data-agent-delete-dialog>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("agents.delete_title", { name: props.name })}</AlertDialogTitle>
          <AlertDialogDescription>{t("agents.delete_body")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel variant="outline" disabled={props.busy}>{t("common.cancel")}</AlertDialogCancel>
          <PublicPart path="agents.sidebar.delete.confirm" value={{ disabled: props.busy }}>
            <AlertDialogAction variant="destructive" data-agent-delete-confirm disabled={props.busy} onClick={props.onDelete}>
              {t("agents.delete")}
            </AlertDialogAction>
          </PublicPart>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
