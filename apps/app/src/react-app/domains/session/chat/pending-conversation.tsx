import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Message, MessageContent } from "@/components/ui/message";
import { t } from "@/i18n";
import { TaskRecovery } from "@/components/chat/task-recovery";
import { presentOpencodeSessionError } from "../sync/session-error";
import { persistableComposerDraftText } from "../surface/composer-state-store";
import { resolvePastedTextPlaceholders } from "../surface/composer/pasted-text";
import { usePendingComputerStore } from "../surface/composer/pending-computer-store";
import { FirstSendComputerError } from "./draft-first-send";
import { isCloudEngineScope } from "@/react-app/kernel/cloud-engine";
import { CloudWorkspaceDraftPicker } from "./cloud-run-control";
import { retryPendingConversation, type PendingConversation } from "./pending-conversation-store";
import { NewTaskComposer, type NewTaskComposerContext } from "./new-task-composer";
import { WorkspaceSandboxModePill } from "../surface/composer/sandbox-mode-pill";

const noop = () => {};

export function PendingConversationView({ conversation, composer }: { conversation: PendingConversation; composer: NewTaskComposerContext | null }) {
  if (conversation.phase === "sandbox-deferred") {
    return <DeferredConversationComposer key={conversation.id} conversation={conversation} composer={composer} />;
  }
  const failed = conversation.phase === "creation-failed";
  const text = persistableComposerDraftText(resolvePastedTextPlaceholders(conversation.submitted.draft, conversation.submitted.pasteParts));
  const computerError = conversation.error instanceof FirstSendComputerError ? conversation.error.message : null;
  const error = failed && !computerError ? presentOpencodeSessionError(conversation.error, t("session.couldnt_send_your_message")) : null;
  const gatewayProviderAuthFailure = error?.kind === "gateway-provider-authentication-failed" || error?.kind === "gateway-provider-permission-denied";
  return <div className="flex h-full min-h-0 flex-col" data-pending-conversation={conversation.id}>
    <div className="relative min-h-0 flex-1">
      <div className="absolute inset-0 overflow-x-hidden overflow-y-auto overscroll-y-contain touch-pan-y px-3 pb-4 pt-4 [scrollbar-gutter:stable] sm:px-5">
        <div className="mx-auto w-full max-w-[720px]">
          <Message className="mx-auto flex w-full max-w-3xl flex-col items-end gap-2 px-2 md:px-10" data-message-role="user">
            <MessageContent className="bg-muted text-foreground max-w-[85%] rounded-3xl px-4 py-2.5 leading-6 sm:max-w-[75%] !select-text not-prose">
              <span className="whitespace-pre-wrap">{text}</span>
              {conversation.submitted.attachments.map((attachment) => <div key={attachment.id} className="text-xs text-muted-foreground">{attachment.name}</div>)}
            </MessageContent>
          </Message>
          {failed ? <TaskRecovery state="failed"
            title={gatewayProviderAuthFailure ? error?.title ?? t("session.couldnt_send_your_message") : t("session.couldnt_send_your_message")}
            description={computerError ?? (gatewayProviderAuthFailure ? error?.description : undefined)}
            technicalDetails={error?.technicalDetails}
            retryLabel={t("session.retry_sending")}
            onRetry={() => { void retryPendingConversation(conversation.id); }}
            actions={computerError && isCloudEngineScope(conversation.destination.workspaceId) ? (
              <CloudWorkspaceDraftPicker workspaceId={conversation.destination.workspaceId} draftKey={conversation.computerDraftKey} busy={false} />
            ) : computerError ? <Button variant="ghost" size="xs" data-testid="pending-conversation-use-this-computer" onClick={() => {
              usePendingComputerStore.getState().clear(conversation.computerDraftKey);
              void retryPendingConversation(conversation.id);
            }}>{t("composer.computer_picker_use_this_computer")}</Button> : undefined}
          /> : null}
        </div>
      </div>
    </div>
    <div className="shrink-0 px-0 pb-2 pt-2 max-lg:pb-0" inert>
      <NewTaskComposer draft="" onDraftChange={noop} onRunTask={noop} busy flush={false}
        computerScope={!failed && isCloudEngineScope(conversation.destination.workspaceId) ? {
          client: null, workspaceId: conversation.destination.workspaceId, draftKey: conversation.computerDraftKey,
        } : undefined}
        context={composer ? { ...composer, draftOwnerKey: undefined, draftScope: null,
          draftSessionId: undefined, destination: undefined, client: null, workspaceId: null } : null} />
    </div>
  </div>;
}

function DeferredConversationComposer({ conversation, composer }: { conversation: PendingConversation; composer: NewTaskComposerContext | null }) {
  const [draft, setDraft] = useState(conversation.submitted.draft);
  return <div className="flex h-full min-h-0 flex-col justify-end">
    <p role="status" data-testid="sandbox-send-note" className="mx-3 mb-2 text-xs text-muted-foreground">{conversation.sandboxNote}</p>
    <NewTaskComposer draft={draft} onDraftChange={setDraft} initialComposer={conversation.submitted} busy={false} flush={false}
      context={composer ? { ...composer, draftOwnerKey: undefined, draftScope: null,
        draftSessionId: undefined, destination: undefined, client: null, workspaceId: null } : null}
      computerScope={{ client: composer?.client ?? null, workspaceId: conversation.destination.workspaceId || null,
        draftKey: conversation.computerDraftKey }}
      sandboxModeControl={<WorkspaceSandboxModePill client={composer?.client ?? null} workspaceId={composer?.workspaceId ?? null}
        onOpenPermissions={() => composer?.onOpenSettingsSection?.("permissions")} />}
      onRunTask={(_text, _attachments, handoff) => {
        handoff?.consume?.();
        return retryPendingConversation(conversation.id, handoff?.submitted);
      }} />
  </div>;
}
