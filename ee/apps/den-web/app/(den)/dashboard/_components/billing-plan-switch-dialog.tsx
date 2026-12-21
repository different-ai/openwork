"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowRightLeft } from "lucide-react";
import { DenButton } from "../../_components/ui/button";
import { DenNotice } from "../../_components/ui/notice";
import { formatMoneyMinor } from "../../_lib/den-flow";
import { previewPlanChange, type PlanChangePreview, type PlanCheckoutTier } from "../../_lib/billing-checkout";
import { planName } from "../../_lib/plan-display";

export function planSwitchDueLabel(preview: PlanChangePreview): string {
  if (preview.amountDueNow > 0) return `${formatMoneyMinor(preview.amountDueNow, preview.currency)} is due now after applying your account balance.`;
  if (preview.creditAmount > 0) return `${formatMoneyMinor(preview.creditAmount, preview.currency)} will be added to your account credit.`;
  return "Nothing is charged now.";
}

function nextChargeLabel(preview: PlanChangePreview): string | null {
  if (!preview.nextChargeAt) return null;
  const date = new Date(preview.nextChargeAt);
  if (Number.isNaN(date.getTime())) return null;
  return `From ${date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}, you pay ${formatMoneyMinor(preview.monthlyTotal, preview.currency)} per ${preview.interval}.`;
}

export function BillingPlanSwitchDialog({
  plan,
  onCancel,
  onConfirm,
}: {
  plan: PlanCheckoutTier;
  onCancel: () => void;
  onConfirm: (preview: PlanChangePreview) => Promise<void>;
}) {
  const [preview, setPreview] = useState<PlanChangePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    previewPlanChange(plan)
      .then((value) => { if (current) setPreview(value); })
      .catch((reason: unknown) => { if (current) setError(reason instanceof Error ? reason.message : "Could not load the price of this change."); });
    return () => { current = false; };
  }, [plan, attempt]);

  async function confirm() {
    if (!preview || preview.plan !== plan || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm(preview);
    } catch (reason) {
      setPreview(null);
      setError(reason instanceof Error ? reason.message : `Could not switch to ${planName(plan)}.`);
      setBusy(false);
    }
  }

  if (typeof document === "undefined") return null;
  const next = preview ? nextChargeLabel(preview) : null;

  const backdrop = (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 px-4 py-6" onClick={busy ? undefined : onCancel}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="plan-switch-title"
        className="w-full max-w-md rounded-[28px] border border-gray-200 bg-white p-6 shadow-[0_24px_80px_-32px_rgba(15,23,42,0.45)]"
        onClick={(event) => event.stopPropagation()}
        data-testid="billing-plan-switch-dialog"
      >
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gray-100 text-gray-700">
            <ArrowRightLeft className="h-5 w-5" aria-hidden />
          </div>
          <div className="min-w-0 flex-1">
            <h2 id="plan-switch-title" className="text-[18px] font-semibold tracking-[-0.02em] text-gray-950">
              Switch to {planName(plan)}?
            </h2>
            {preview ? (
              <div className="mt-2 grid gap-2 text-[13px] leading-6 text-gray-600" data-testid="billing-plan-switch-summary">
                <p>
                  {preview.people} {preview.people === 1 ? "person" : "people"}: {formatMoneyMinor(preview.previousMonthlyTotal, preview.currency)} → {formatMoneyMinor(preview.monthlyTotal, preview.currency)} per {preview.interval}.
                </p>
                <p className="font-medium text-gray-950" data-testid="billing-plan-switch-due">{planSwitchDueLabel(preview)}</p>
                {next ? <p>{next}</p> : null}
              </div>
            ) : !error ? (
              <p className="mt-2 text-[13px] text-gray-500">Checking the price with Stripe…</p>
            ) : null}
          </div>
        </div>

        {error ? <DenNotice className="mt-4" tone="error" message={error} /> : null}

        <div className="mt-6 flex justify-end gap-2">
          <DenButton variant="ghost" size="sm" disabled={busy} onClick={onCancel}>Cancel</DenButton>
          {error ? (
            <DenButton size="sm" onClick={() => { setError(null); setAttempt((n) => n + 1); }}>Check price again</DenButton>
          ) : (
            <DenButton size="sm" disabled={!preview} loading={busy} onClick={() => void confirm()} data-testid="billing-plan-switch-confirm">
              Switch to {planName(plan)}
            </DenButton>
          )}
        </div>
      </div>
    </div>
  );
  return createPortal(<div data-den-portal="" className="contents">{backdrop}</div>, document.body);
}
