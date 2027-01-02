import { Link } from "react-router";
import { PublicPart } from "@openwork/ui/modules";
import { Button, buttonVariants } from "@/components/ui/button";
import type { DispatchAction } from "@/components/chat/message-list-provider";
import { ContinueWithModel, ProviderRecoveryActions, TaskRecovery, useModelRecovery, useProviderTest } from "@/components/chat/task-recovery";
import { presentOpencodeSessionError, sessionErrorAction, sessionErrorRemediationFirst, type OpencodeSessionErrorPresentation } from "../sync/session-error";

export type SessionErrorCardError = {
  message: string;
  presentation?: OpencodeSessionErrorPresentation;
  kind?: "model-not-found";
  suggestions?: Array<{ providerID: string; modelID: string }>;
};

export function SessionErrorCard({ error, developerMode, onDismiss, onRetry, retryLabel = "Retry sending", onChangeModel, onOpenModelPicker, dispatchAction }: {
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
  const recovery = useModelRecovery();
  const continuation = presentation.gatewayFailure && onRetry ? recovery : null;
  const test = useProviderTest(error.kind === "model-not-found" ? "model-unavailable" : presentation.gatewayFailure ? "gateway" : presentation.kind);
  const action = sessionErrorAction(presentation);
  const changeModel = onOpenModelPicker ? () => { onOpenModelPicker(); if (!onRetry) onDismiss(); } : undefined;
  const onAction = action?.target === "model" ? changeModel
    : action && dispatchAction ? () => dispatchAction(action.request) : undefined;
  const remediationFirst = error.kind === "model-not-found" || sessionErrorRemediationFirst(presentation.kind);
  const providerBudget = presentation.kind === "provider-budget-exceeded";
  const remedy = test ? <ProviderRecoveryActions test={test} change={changeModel} /> : error.kind === "model-not-found" && changeModel ? <>
    {onChangeModel && error.suggestions?.map((suggestion) => <Button key={`${suggestion.providerID}/${suggestion.modelID}`} variant="ghost" size="xs"
      onClick={() => { onChangeModel(suggestion); if (!onRetry) onDismiss(); }}>Use {suggestion.providerID}/{suggestion.modelID}</Button>)}
    <Button variant="ghost" size="xs" onClick={changeModel}>Change model</Button>
  </> : action && onAction ? <Button variant="ghost" size="xs" data-testid={action.testId}
    onClick={onAction}>{action.label}</Button> : null;
  return (
    <TaskRecovery testId="session-error-card" title={presentation.title}
      description={presentation.description} technicalDetails={developerMode ? presentation.technicalDetails : null}
      onRetry={continuation || providerBudget || (test && retryLabel !== "Send anyway") ? undefined : onRetry} retryLabel={retryLabel} retryTestId="session-error-resume"
      beforeRetry={remediationFirst ? <>
        {providerBudget ? <Link to="/settings/usage" className={buttonVariants({ variant: "ghost", size: "xs" })}>See usage</Link> : null}
        {continuation && <ContinueWithModel {...continuation} />}
        {remedy}
        {presentation.gatewayFailure && action?.target === "connection" && changeModel
          ? <PublicPart path="chat.recovery.provider.change" value={{ label: "Change model" }}>
              {({ label }) => <Button variant="ghost" size="xs" onClick={changeModel}>{label}</Button>}
            </PublicPart> : null}
      </> : null}
      actions={<>
        {remediationFirst ? null : remedy}
        <Button variant="ghost" size="xs" aria-label="Dismiss error" onClick={onDismiss}>Dismiss</Button>
      </>} />
  );
}
