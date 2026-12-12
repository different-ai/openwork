"use client";

import { useIsMutating } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { useId } from "react";
import type { WorkbotModelTest } from "@openwork/types/den/workbot-settings";
import { DenButton } from "../../_components/ui/button";
import { DenNotice } from "../../_components/ui/notice";
import { DenSkeleton } from "../../_components/ui/skeleton";
import { SettingRow } from "./scoped-setting";
import { effectiveWorkbotModel, isWorkbotModelListed, workbotModelName } from "./workbot-model-options";
import { useTestWorkbotDefaultModel, useWorkbotSettings, workbotSettingsQueryKey } from "./workbot-settings-data";

const testFailureMessages = {
  model_unavailable: "Model unavailable. Choose an available model.",
  runner_unavailable: "Couldn't reach Workbot's models. Ask your deployment admin.",
  credentials_unavailable: "Model key missing. Ask your deployment admin.",
  authentication_failed: "Access refused. Check the model key.",
  payment_required: "Payment required. Check the model account.",
  provider_unavailable: "Model didn't answer. Try again later.",
  timed_out: "Test timed out. Try again later.",
  invalid_response: "No usable answer. Check the model route.",
  busy: "Another test is running. Try again shortly.",
} satisfies Record<Extract<WorkbotModelTest, { status: "failed" }>["errorCode"], string>;

export function WorkbotModelDiagnostics({ orgId, canEdit }: { orgId: string; canEdit: boolean }) {
  const labelId = useId();
  const query = useWorkbotSettings(orgId, Boolean(orgId));
  const saving = useIsMutating({ mutationKey: [...workbotSettingsQueryKey(orgId), "save"], exact: true }) > 0;
  const settings = query.data;
  const model = settings ? effectiveWorkbotModel(settings) : null;
  const availabilityKnown = !query.isError && settings?.runnerReachable === true;
  const available = availabilityKnown && isWorkbotModelListed(settings, model);
  const unavailable = availabilityKnown && !available;
  const unavailableName = model && settings ? workbotModelName(settings, model) : null;

  const warning = unavailable
    ? <DenNotice
        tone="warning"
        presentation="inline"
        className="px-0 text-[var(--dls-text-primary)]"
        message={model
          ? `Workbot can't use ${unavailableName === "Unavailable model" ? "the saved model" : unavailableName} right now, so new messages won't send. Choose an available model or ask your model administrator to check your AI Gateway access. Existing conversations are kept.`
          : "Workbot has no default model, so new messages won't send. Choose an available model or ask your model administrator to check AI Gateway."}
      />
    : null;

  return (
    <>
      <div>
        <SettingRow flush label="Model availability" labelId={labelId}>
          {query.isPending ? <DenSkeleton className="h-4 w-16" /> : (
            <span role="status" className="text-[13px] text-[var(--dls-text-secondary)]" data-testid="workbot-default-readiness">
              {!availabilityKnown ? "Couldn't check" : available ? "Available" : "Unavailable"}
            </span>
          )}
          <DenButton
            variant="secondary"
            size="sm"
            aria-label="Check availability"
            loading={query.isFetching}
            disabled={!orgId || saving}
            onClick={() => void query.refetch()}
          >
            Check availability
          </DenButton>
        </SettingRow>
        {warning}
      </div>
      <WorkbotModelCompletionCheck
        key={JSON.stringify([orgId, settings?.model, model])}
        orgId={orgId}
        canTest={Boolean(orgId && settings) && !query.isError && canEdit && !saving}
      />
    </>
  );
}

function WorkbotModelCompletionCheck({ orgId, canTest }: { orgId: string; canTest: boolean }) {
  const labelId = useId();
  const statusId = useId();
  const test = useTestWorkbotDefaultModel(orgId);
  const testing = useIsMutating({ mutationKey: [...workbotSettingsQueryKey(orgId), "test-default"], exact: true }) > 0;
  const result = test.data;
  const status = test.isPending ? "Testing a short request that may use paid inference"
    : test.isError ? test.error.message || "Couldn't test the model. Try again."
    : result?.status === "answered" ? "Answered"
    : result?.status === "failed" ? testFailureMessages[result.errorCode]
    : "Not tested (may use paid inference)";

  return (
    <div>
      <SettingRow flush label="Completion check" labelId={labelId}>
        <span id={statusId} role="status" className="text-[13px] text-[var(--dls-text-secondary)]" data-testid="workbot-model-test-result">
          {status}
        </span>
        <DenButton
          variant="secondary"
          size="sm"
          aria-label="Test model"
          aria-describedby={statusId}
          loading={test.isPending}
          disabled={!canTest || testing}
          title="Sends a short synthetic prompt and may use paid inference. No chats or connected apps are used."
          onClick={() => test.mutate()}
        >
          Test model
        </DenButton>
      </SettingRow>
      {result ? (
        <details className="group pb-3 text-[13px] text-[var(--dls-text-secondary)]">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-sm font-medium [&::-webkit-details-marker]:hidden">
            <ChevronRight size={16} strokeWidth={1.5} aria-hidden="true" className="shrink-0 transition-transform duration-150 ease-out group-open:rotate-90 motion-reduce:transition-none" />
            Test details
          </summary>
          <dl className="mt-2 grid gap-1 pl-5 [overflow-wrap:anywhere]">
            <div><dt className="font-medium">Requested model</dt><dd className="font-mono">{result.requestedModel}</dd></div>
            <div><dt className="font-medium">Provider-reported model</dt><dd className="font-mono">{result.reportedModel ?? "Not reported"}</dd></div>
          </dl>
        </details>
      ) : null}
    </div>
  );
}
