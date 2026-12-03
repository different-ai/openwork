import { Button } from "@/components/ui/button";
import type { DispatchAction } from "@/components/chat/message-list-provider";
import { TaskRecovery } from "@/components/chat/task-recovery";
import { presentOpencodeSessionError, sessionErrorAction, type OpencodeSessionErrorPresentation } from "../sync/session-error";

export type SessionErrorCardError = {
  message: string;
  presentation?: OpencodeSessionErrorPresentation;
  kind?: "model-not-found";
  suggestions?: Array<{ providerID: string; modelID: string }>;
};

export function SessionErrorCard({ error, developerMode, onDismiss, onRetry, onChangeModel, onOpenModelPicker, dispatchAction }: {
  error: SessionErrorCardError;
  developerMode: boolean;
  onDismiss: () => void;
  onRetry?: () => void;
  onChangeModel?: (model: { providerID: string; modelID: string }) => void;
  onOpenModelPicker?: () => void;
  dispatchAction?: (action: DispatchAction) => void;
}) {
  const presentation = error.presentation ?? presentOpencodeSessionError(error.message);
  const action = sessionErrorAction(presentation);
  const onAction = action?.target === "model" ? onOpenModelPicker
    : action && dispatchAction ? () => dispatchAction(action.request) : undefined;
  return (
    <TaskRecovery testId="session-error-card" title={presentation.title}
      description={presentation.description} technicalDetails={developerMode ? presentation.technicalDetails : null}
      onRetry={onRetry} retryLabel="Retry sending" retryTestId="session-error-resume"
      actions={<>
        {error.kind === "model-not-found" && onOpenModelPicker ? <>
          {onChangeModel && error.suggestions?.map((suggestion) => <Button key={`${suggestion.providerID}/${suggestion.modelID}`} variant="ghost" size="xs"
            onClick={() => onChangeModel(suggestion)}>Use {suggestion.providerID}/{suggestion.modelID}</Button>)}
          <Button variant="ghost" size="xs" onClick={onOpenModelPicker}>Change model</Button>
        </> : action && onAction ? <Button variant="ghost" size="xs" data-testid={action.testId}
          onClick={onAction}>{action.label}</Button> : null}
        <Button variant="ghost" size="xs" aria-label="Dismiss error" onClick={onDismiss}>Dismiss</Button>
      </>} />
  );
}
