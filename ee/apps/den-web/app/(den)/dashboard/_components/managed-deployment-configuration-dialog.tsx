"use client";

import { Dialog } from "@base-ui/react/dialog";
import { assistantsEnabled, gatewayAssistants, type AwsManagedDeploymentInput, type ManagedDeployment } from "@openwork/types/den/managed-deployments";
import { LockKeyhole, X } from "lucide-react";
import { useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { DenButton } from "../../_components/ui/button";
import { DenCheckbox } from "../../_components/ui/checkbox";
import { DenInput } from "../../_components/ui/input";
import { ManagedDeploymentAssistants } from "./managed-deployment-assistants";
import {
  EMPTY_EMAIL, GATEWAY_RUNTIME_NOT_ENABLED, configurationDraft, configurationEntry, consentSentence, emailLockReason, fixedConfigurationRows, gatewayLockReason, hasConfiguration, planConfigurationDraft,
  planLockReason, runtimeLabel, withEmail,
  type DraftPlan, type EditableDeployment, type EmailDraft,
} from "./managed-deployment-configuration-state";
import {
  ConfigurationChangeList, ConfigurationLockLine, DeploymentConfigurationChangedError, failureMessage, loadDeployment, requestConfigurationChange,
  type ConfigurationControls,
} from "./managed-deployment-configuration-summary";

type AcceptedPlan = Extract<DraftPlan, { ok: true }>["plan"];

export function ConfigurationChangeForm({ deployment, draft, onDraft, planned, assistantsAvailable, busy = false, error = null, onReview }: {
  deployment: EditableDeployment; draft: AwsManagedDeploymentInput; onDraft: (draft: AwsManagedDeploymentInput) => void; planned: DraftPlan;
  assistantsAvailable: boolean; busy?: boolean; error?: string | null; onReview: () => void;
}) {
  const fixedHeading = useId();
  const emailHeading = useId();
  const emailLockId = useId();
  const tlsId = useId();
  const secretHintId = useId();
  const gatewayLockId = useId();
  const entry = configurationEntry(deployment, { enabled: true, canManage: true });
  const locked = entry.disabled || busy;
  const recordedGateway = deployment.target.runtimeProfile === "gateway";
  const addingGateway = !recordedGateway && draft.target.runtimeProfile === "gateway";
  const gatewayLock = recordedGateway ? null : gatewayLockReason(deployment, assistantsAvailable);
  const changed = planned.ok && planned.plan.changes.length > 0;
  const planLock = planned.ok && changed ? planLockReason(deployment, planned.plan, assistantsAvailable) : null;
  const missing = !error && !planned.ok && planned.incomplete ? planned.message : null;
  const message = error ?? (planned.ok || planned.incomplete ? null : planned.message);
  const email = draft.target.email ?? EMPTY_EMAIL;
  const emailLock = emailLockReason(deployment);
  const emailLocked = locked || emailLock !== null;
  const setEmail = (change: Partial<EmailDraft>) => onDraft(withEmail(draft, { ...email, ...change }));
  const emailInvalid = (key: keyof EmailDraft) => (!planned.ok && planned.field === `target.email.${key}` ? true : undefined);
  const setAssistants = (assistants: AwsManagedDeploymentInput["target"]["assistants"]) => onDraft({ ...draft, target: { ...draft.target, assistants } });
  const runtime = (
    <ManagedDeploymentAssistants value={draft.target.assistants} profile="gateway" onChange={setAssistants} enabled={assistantsAvailable} disabled={locked} openByDefault
      lockReason={assistantsAvailable ? undefined : GATEWAY_RUNTIME_NOT_ENABLED} />
  );
  return (
    <form noValidate className="space-y-4" data-testid="deployment-configuration-form" onSubmit={(event) => { event.preventDefault(); if (changed && !planLock && !locked) onReview(); }}>
      <label className="block space-y-1 text-[13px]"><span className="text-gray-700">Name</span>
        <DenInput value={draft.name} maxLength={80} disabled={locked} aria-invalid={!planned.ok && planned.field === "name" ? true : undefined} onChange={(event) => onDraft({ ...draft, name: event.target.value })} /></label>
      <label className="block space-y-1 text-[13px]"><span className="text-gray-700">First administrator email</span>
        <DenInput type="email" value={draft.ownerEmail} disabled={locked} aria-invalid={!planned.ok && planned.field === "ownerEmail" ? true : undefined} onChange={(event) => onDraft({ ...draft, ownerEmail: event.target.value })} /></label>

      {recordedGateway ? runtime : addingGateway ? (
        <div className="space-y-2" data-testid="deployment-configuration-gateway">
          {runtime}
          <DenButton type="button" variant="ghost" size="inline" disabled={locked} data-testid="deployment-configuration-keep-runtime"
            onClick={() => onDraft({ ...draft, target: { ...draft.target, runtimeProfile: deployment.target.runtimeProfile, assistants: deployment.target.assistants } })}>
            {assistantsEnabled(deployment.target.assistants) ? "Keep the current runtime" : "Keep core services only"}
          </DenButton>
        </div>
      ) : (
        <div className="space-y-2 text-[13px]">
          <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-4 gap-y-2" data-testid="deployment-configuration-runtime">
            <span className="text-gray-700">Runtime</span>
            <span className="flex flex-wrap items-center gap-3">
              <span className="text-gray-900">{runtimeLabel(deployment.target)}</span>
              <DenButton type="button" variant="secondary" size="sm" disabled={locked || gatewayLock !== null} aria-describedby={gatewayLock ? gatewayLockId : undefined} data-testid="deployment-configuration-add-gateway"
                onClick={() => onDraft({ ...draft, target: { ...draft.target, runtimeProfile: "gateway", assistants: gatewayAssistants(deployment.target.assistants) } })}>Add gateway runtime</DenButton>
            </span>
          </div>
          <ConfigurationLockLine id={gatewayLockId} reason={gatewayLock} testId="deployment-configuration-gateway-lock" />
        </div>
      )}

      <section aria-labelledby={emailHeading} aria-describedby={emailLock ? emailLockId : undefined} className="space-y-3 text-[13px]" data-testid="deployment-configuration-email">
        <div className="space-y-1">
          <h3 id={emailHeading} className="font-semibold text-gray-900">Outbound email</h3>
          <p className="text-gray-500">Sends invitations and sign-in codes through your SMTP server, such as Amazon SES. Leave empty to keep email off.</p>
        </div>
        <ConfigurationLockLine id={emailLockId} reason={emailLock} testId="deployment-configuration-email-lock" />
        <label className="block space-y-1"><span className="text-gray-700">Sender address</span>
          <DenInput type="email" value={email.from} maxLength={254} placeholder="openwork@example.com" disabled={emailLocked} aria-invalid={emailInvalid("from")} onChange={(event) => setEmail({ from: event.target.value })} /></label>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_7rem]">
          <label className="block space-y-1"><span className="text-gray-700">SMTP host</span>
            <DenInput value={email.smtpHost} maxLength={253} placeholder="email-smtp.us-east-1.amazonaws.com" autoCapitalize="none" spellCheck={false} disabled={emailLocked} aria-invalid={emailInvalid("smtpHost")}
              onChange={(event) => setEmail({ smtpHost: event.target.value })} /></label>
          <label className="block space-y-1"><span className="text-gray-700">Port</span>
            <DenInput inputMode="numeric" value={email.smtpPort ? String(email.smtpPort) : ""} maxLength={5} disabled={emailLocked} aria-invalid={emailInvalid("smtpPort")}
              onChange={(event) => setEmail({ smtpPort: Number(event.target.value.replace(/\D/g, "")) })} /></label>
        </div>
        <label className="flex items-start gap-3 text-gray-700">
          <DenCheckbox className="mt-0.5" checked={email.smtpSecure} disabled={emailLocked} aria-labelledby={tlsId} onCheckedChange={(checked) => setEmail({ smtpSecure: checked })} />
          <span id={tlsId} className="min-w-0">Connect with TLS from the start (usually port 465). Leave off for STARTTLS on port 587.</span>
        </label>
        <div className="space-y-1">
          <label className="block space-y-1"><span className="text-gray-700">Credentials secret ARN (optional)</span>
          <DenInput aria-describedby={secretHintId} value={email.smtpCredentialsSecretArn ?? ""} maxLength={2048} autoCapitalize="none" spellCheck={false} disabled={emailLocked} aria-invalid={emailInvalid("smtpCredentialsSecretArn")}
            onChange={(event) => setEmail({ smtpCredentialsSecretArn: event.target.value.trim() })} /></label>
          <p id={secretHintId} className="text-gray-500">A Secrets Manager secret in this AWS account and region whose value is JSON with <code>username</code> and <code>password</code> keys. The value stays in your AWS account.</p>
        </div>
      </section>

      <section aria-labelledby={fixedHeading} className="space-y-1 text-[13px]" data-testid="deployment-configuration-fixed">
        <h3 id={fixedHeading} className="font-semibold text-gray-900">Fixed at installation</h3>
        <p className="text-gray-500">Set when the deployment was installed. Create a new deployment to use different values.</p>
        <dl>
          {fixedConfigurationRows(deployment).map((row) => (
            <div key={row.field} className="flex min-h-10 items-center justify-between gap-4 border-b border-gray-100 py-2 last:border-b-0" data-field={row.field}>
              <dt className="shrink-0 text-gray-500">{row.label}</dt>
              <dd className="flex min-w-0 items-center gap-2 text-right text-gray-700 [overflow-wrap:anywhere]">{row.value}<LockKeyhole aria-hidden className="size-4 shrink-0 text-[color:var(--dls-text-secondary)]" /></dd>
            </div>
          ))}
        </dl>
      </section>

      <ConfigurationLockLine reason={entry.reason ?? planLock ?? missing} testId="deployment-configuration-lock" />
      {message ? <p role="alert" className="text-[13px] text-red-700" data-testid="deployment-configuration-error">{message}</p> : null}
      <div className="flex justify-end">
        <DenButton type="submit" data-testid="deployment-configuration-review" disabled={!changed || planLock !== null || locked}>Review changes</DenButton>
      </div>
    </form>
  );
}

export function ConfigurationChangeReview({ deployment, plan, consent, onConsent, busy = false, error = null, onBack, onSubmit }: {
  deployment: EditableDeployment; plan: AcceptedPlan; consent: boolean; onConsent: (consent: boolean) => void;
  busy?: boolean; error?: string | null; onBack: () => void; onSubmit: () => void;
}) {
  const consentId = useId();
  return (
    <div className="space-y-4" data-testid="deployment-configuration-review-step">
      <ConfigurationChangeList deployment={deployment} changes={plan.changes} effects />
      {plan.requiresApproval ? (
        <label className="flex items-start gap-3 text-[13px] text-gray-700">
          <DenCheckbox className="mt-0.5" checked={consent} disabled={busy} aria-labelledby={consentId} onCheckedChange={(checked) => onConsent(checked)} />
          <span id={consentId} className="min-w-0" data-testid="deployment-configuration-consent">{consentSentence(deployment, plan.changes)}</span>
        </label>
      ) : null}
      {error ? <p role="alert" className="text-[13px] text-red-700" data-testid="deployment-configuration-error">{error}</p> : null}
      <div className="flex justify-end gap-2">
        <DenButton type="button" variant="secondary" disabled={busy} data-testid="deployment-configuration-back" onClick={onBack}>Back</DenButton>
        <DenButton type="button" data-testid="deployment-configuration-submit" loading={busy} disabled={plan.requiresApproval && !consent} onClick={onSubmit}>{plan.requiresApproval ? "Prepare AWS approval" : "Save name"}</DenButton>
      </div>
    </div>
  );
}

function ConfigurationChangeEditor({ deployment, assistantsAvailable, busy, onBusy, controls, onClose }: {
  deployment: EditableDeployment; assistantsAvailable: boolean; busy: boolean; onBusy: (busy: boolean) => void; controls: ConfigurationControls; onClose: () => void;
}) {
  const [base, setBase] = useState(deployment);
  const [draft, setDraft] = useState(() => configurationDraft(deployment));
  const [step, setStep] = useState<"form" | "review">("form");
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const planned = planConfigurationDraft(base, draft);

  function show(next: "form" | "review") {
    if (next === step) return;
    flushSync(() => { setStep(next); setConsent(false); setError(null); });
    container.current?.focus();
  }

  async function submit() {
    if (!planned.ok) return;
    onBusy(true); setError(null);
    try {
      await controls.runReauthableAction("Prepare configuration change", async () => {
        const result = await requestConfigurationChange(base, planned.configuration);
        controls.onResult(result.deployment, result.outcome === "approval_required" ? result : null);
        onClose();
      });
    } catch (failure) {
      if (failure instanceof DeploymentConfigurationChangedError) {
        const current = await loadDeployment(base.id);
        if (current) controls.onResult(current, null);
        if (current && hasConfiguration(current)) { setBase(current); setDraft(configurationDraft(current)); }
        show("form");
      }
      setError(failureMessage(failure));
    } finally {
      onBusy(false);
    }
  }

  return (
    <div ref={container} tabIndex={-1} role="group" aria-label={step === "review" ? "Review changes" : "Configuration"} data-step={step}>
      {step === "review" && planned.ok
        ? <ConfigurationChangeReview deployment={base} plan={planned.plan} consent={consent} onConsent={setConsent} busy={busy} error={error} onBack={() => show("form")} onSubmit={() => { void submit(); }} />
        : <ConfigurationChangeForm deployment={base} draft={draft} onDraft={(next) => { setDraft(next); setError(null); }} planned={planned} assistantsAvailable={assistantsAvailable} busy={busy} error={error} onReview={() => show("review")} />}
    </div>
  );
}

export function ManagedDeploymentConfigurationDialog({ deployment, open, onOpenChange, assistantsAvailable, controls }: {
  deployment: ManagedDeployment | null; open: boolean; onOpenChange: (open: boolean) => void; assistantsAvailable: boolean; controls: ConfigurationControls;
}) {
  const [busy, setBusy] = useState(false);
  if (!deployment || !hasConfiguration(deployment)) return null;
  return (
    <Dialog.Root open={open && !controls.reauthDialogOpen} disablePointerDismissal onOpenChange={(next) => { if (!busy) onOpenChange(next); }}>
      <Dialog.Portal keepMounted={open}>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/30" />
        <Dialog.Popup data-testid="deployment-configuration-dialog" className="fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[min(92vw,32rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl bg-white p-6 shadow-[0_24px_60px_-24px_rgba(15,23,42,0.35)]">
          <div className="mb-5 flex items-center justify-between">
            <Dialog.Title className="text-[15px] font-semibold text-gray-900">Edit configuration</Dialog.Title>
            <Dialog.Close render={<DenButton type="button" variant="ghost" aria-label="Close" disabled={busy}><X aria-hidden className="size-4" /></DenButton>} />
          </div>
          <ConfigurationChangeEditor deployment={deployment} assistantsAvailable={assistantsAvailable} busy={busy} onBusy={setBusy} controls={controls} onClose={() => onOpenChange(false)} />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
