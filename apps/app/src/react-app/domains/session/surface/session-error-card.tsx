import { Link } from "react-router";
import { Button, buttonVariants } from "@/components/ui/button";
import type { DispatchAction } from "@/components/chat/message-list-provider";
import { TaskRecovery } from "@/components/chat/task-recovery";
import { presentOpencodeSessionError, sessionErrorAction, sessionErrorRemediationFirst, type OpencodeSessionErrorPresentation } from "../sync/session-error";
import { t } from "@/i18n";

export type SessionErrorCardError = {
  message: string;
  presentation?: OpencodeSessionErrorPresentation;
  kind?: "model-not-found";
  suggestions?: Array<{ providerID: string; modelID: string }>;
};

export function SessionErrorCard({ error, developerMode, onDismiss, onRetry, retryLabel = t("session.retry_sending"), onChangeModel, onOpenModelPicker, dispatchAction }: {
  error: SessionErrorCardError;
  developerMode: boolean;
  onDismiss: () => void;
  onRetry?: () => void;
  retryLabel?: string;
  onChangeModel?: (model: { providerID: string; modelID: string }) => void;
  onOpenModelPicker?: () => void;
  dispatchAction?: (action: DispatchAction) => void;
}) {
  const presentation = error.presentation ?? presentOpencodeSessionError(error.message);
  const action = sessionErrorAction(presentation);
  const changeModel = onOpenModelPicker ? () => { onOpenModelPicker(); if (!onRetry) onDismiss(); } : undefined;
  const onAction = action?.target === "model" ? changeModel
    : action && dispatchAction ? () => dispatchAction(action.request) : undefined;
  const remediationFirst = error.kind === "model-not-found" || sessionErrorRemediationFirst(presentation.kind);
  const providerBudget = presentation.kind === "provider-budget-exceeded";
  const remedy = error.kind === "model-not-found" && changeModel ? <>
    {onChangeModel && error.suggestions?.map((suggestion) => <Button key={`${suggestion.providerID}/${suggestion.modelID}`} variant="ghost" size="xs"
      onClick={() => { onChangeModel(suggestion); if (!onRetry) onDismiss(); }}>{t("session.use_2", { provider_id: suggestion.providerID, model_id: suggestion.modelID })}</Button>)}
    <Button variant="ghost" size="xs" onClick={changeModel}>{t("common.change_model")}</Button>
  </> : action && onAction ? <Button variant="ghost" size="xs" data-testid={action.testId}
    onClick={onAction}>{action.label}</Button> : null;
  return (
    <TaskRecovery testId="session-error-card" title={presentation.title}
      description={presentation.description} technicalDetails={developerMode ? presentation.technicalDetails : null}
      onRetry={providerBudget ? undefined : onRetry} retryLabel={retryLabel} retryTestId="session-error-resume"
      beforeRetry={remediationFirst ? <>
        {providerBudget ? <Link to="/settings/usage" className={buttonVariants({ variant: "ghost", size: "xs" })}>{t("common.see_usage")}</Link> : null}
        {remedy}
      </> : null}
      actions={<>
        {remediationFirst ? null : remedy}
        <Button variant="ghost" size="xs" aria-label={t("session.dismiss_error")} onClick={onDismiss}>{t("question_modal.dismiss")}</Button>
      </>} />
  );
}
