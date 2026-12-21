"use client";

import { useState } from "react";
import { z } from "zod";
import { DenButton } from "../../app/(den)/_components/ui/button";
import { DenInput } from "../../app/(den)/_components/ui/input";
import { sendAdmin } from "./admin-request";

function formatAmount(amount: number, currency: string) {
  const format = new Intl.NumberFormat("en-US", { style: "currency", currency });
  return format.format(amount / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2));
}

const preview = z.object({
  confirmation: z.string(), applied: z.boolean(),
  quote: z.object({ minimum: z.number(), quantity: z.number(), unitAmount: z.number(), currency: z.string(), interval: z.string(), end: z.string(), priceId: z.string() }),
});

export function EnterpriseAdoption({ path, onSaved }: { path: string; onSaved: () => void }) {
  const [subscriptionId, setId] = useState("");
  const [review, setReview] = useState<z.infer<typeof preview> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit() {
    setBusy(true);
    setError("");
    try {
      const result = await sendAdmin(`${path}/enterprise-adoption`, "POST", { subscriptionId: subscriptionId.trim(), confirm: review?.confirmation });
      if (!result.ok) throw new Error(result.message);
      const data = preview.parse(result.payload);
      if (data.applied) { setReview(null); onSaved(); } else setReview(data);
    } catch (e) {
      setReview(null);
      setError(e instanceof Error ? e.message : "Check the subscription before trying again.");
    } finally { setBusy(false); }
  }
  return <details className="mt-4 max-w-xl border-t border-[var(--dls-border)] py-3 text-[13px]">
    <summary className="cursor-pointer font-medium">Link an existing Stripe agreement</summary>
    <div className="mt-3 grid gap-3">
      <label>Subscription ID<DenInput disabled={busy} value={subscriptionId} onChange={(e) => { setId(e.target.value); setReview(null); setError(""); }} placeholder="sub_…" /></label>
      {review ? <p>{review.quote.quantity} seats · minimum {review.quote.minimum} · {formatAmount(review.quote.unitAmount, review.quote.currency)} per seat per {review.quote.interval} · {review.quote.priceId} · through {review.quote.end}. Linking moves this plan to Stripe without a charge or change to access.</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      <DenButton type="button" size="sm" disabled={busy || !subscriptionId.trim()} onClick={() => void submit()}>{review ? "Link without charging" : "Preview agreement"}</DenButton>
    </div>
  </details>;
}
