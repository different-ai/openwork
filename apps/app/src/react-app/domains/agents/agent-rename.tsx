import { PERSONAL_AGENT_NAME_MAX_LENGTH, type PersonalAgentDetail, type PersonalAgentRole } from "@openwork/types/den/personal-agents";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { toast } from "sonner";

import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";

import { agentChatsInScope, useAgentChatStore } from "./agent-chat-store";
import type { AgentsRuntime } from "./agents-runtime";
import { agentListKey, agentsQueryRoot } from "./use-agents";

export function canRenameAgent(role: PersonalAgentRole): boolean {
  return role === "owner" || role === "manager";
}

type RenameInput = { runtime: AgentsRuntime; agentId: string; name: string };

export function useRenameAgent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ runtime, agentId, name }: RenameInput) => runtime.client.updatePersonalAgent(runtime.organizationId, agentId, { name }),
    onSuccess: (updated, { runtime, agentId }) => {
      if ("request" in updated) return;
      queryClient.setQueryData<PersonalAgentDetail[]>(agentListKey(runtime), (items) => items?.map((item) => item.agent.id === agentId ? updated : item));
      const store = useAgentChatStore.getState();
      for (const chat of agentChatsInScope(store.chats, runtime)) {
        if (chat.agentId === agentId) store.save(runtime, chat.sessionId, { agentName: updated.agent.name });
      }
    },
    onError: () => toast.error(t("agents.rename_failed")),
    onSettled: (_updated, _error, { runtime }) => queryClient.invalidateQueries({ queryKey: agentsQueryRoot(runtime) }),
  });
}

export function AgentRenameDialog(props: {
  open: boolean;
  name: string;
  busy: boolean;
  onNameChange: (name: string) => void;
  onClose: () => void;
  onSave: () => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const canSave = props.name.trim().length > 0 && !props.busy;
  return (
    <Dialog open={props.open} onOpenChange={(open) => { if (!open) props.onClose(); }}>
      <DialogContent className="lg:max-w-sm" initialFocus={inputRef} data-agent-rename-dialog>
        <DialogHeader>
          <PublicPart path="agents.sidebar.rename.heading" value={{ label: t("agents.rename") }}>
            {({ label }) => (
              <DialogTitle>{label}</DialogTitle>
            )}
          </PublicPart>
        </DialogHeader>
        <Field>
          <PublicPart path="agents.sidebar.rename.field" value={{ label: t("agents.rename_label") }}>
            {({ label }) => (
              <><FieldLabel htmlFor="rename-agent-name">{label}</FieldLabel>
              <Input
                ref={inputRef}
                id="rename-agent-name"
                type="text"
                maxLength={PERSONAL_AGENT_NAME_MAX_LENGTH}
                value={props.name}
                onChange={(event) => props.onNameChange(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229) return;
                  event.preventDefault();
                  if (canSave) props.onSave();
                }}
              /></>
            )}
          </PublicPart>
        </Field>
        <DialogFooter>
          <DialogClose disabled={props.busy} render={<Button variant="outline" type="button" disabled={props.busy} />}>
            {t("common.cancel")}
          </DialogClose>
          <PublicPart path="agents.sidebar.rename.save" value={{ disabled: !canSave }}>
            {({ disabled }) => (
              <Button type="button" data-agent-rename-save disabled={disabled} onClick={props.onSave}>
                {t("common.save")}
              </Button>
            )}
          </PublicPart>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
