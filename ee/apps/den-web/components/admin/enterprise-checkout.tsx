"use client";

import { useState, type FormEvent } from "react";
import { z } from "zod";
import { DenButton } from "../../app/(den)/_components/ui/button";
import { DenInput } from "../../app/(den)/_components/ui/input";
import { DenSelect } from "../../app/(den)/_components/ui/select";
import { sendAdmin } from "./admin-request";

const resultSchema = z.object({
  issued: z.boolean(), confirmation: z.string(), url: z.string().url().optional(), subscriptionId: z.string().optional(),
  quote: z.object({ quantity: z.number(), unitAmount: z.number(), email: z.string(), interval: z.string(), end: z.string(), collection: z.string() }),
});

export function EnterpriseCheckout({ path }: { path: string }) {
  const [result, setResult] = useState<z.infer<typeof resultSchema> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || result?.issued) return;
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError("");
    try {
      const response = await sendAdmin(`${path}/enterprise-contract`, "POST", { ...fields, minimum: Number(fields.minimum), confirm: result?.confirmation });
      if (!response.ok) { setError(response.message); setResult(null); return; }
      setResult(resultSchema.parse(response.payload));
    } catch {
      setError("Check Stripe before retrying. The payment request may already exist.");
      setResult(null);
    } finally { setBusy(false); }
  }
  const quote = result?.quote;
  return <details className="max-w-xl border-t border-[var(--dls-border)] py-3 text-[13px]">
    <summary className="cursor-pointer font-medium">New Enterprise agreement</summary>
    <form onSubmit={submit} onChange={() => { setResult(null); setError(""); }}>
      <fieldset disabled={busy || result?.issued} className="mt-3 grid grid-cols-2 gap-3">
        <label>Stripe customer<DenInput name="customerId" placeholder="cus_…" required /></label>
        <label>Contract price<DenInput name="priceId" placeholder="price_…" required /></label>
        <label>Restricted portal<DenInput name="portalId" placeholder="bpc_…" required /></label>
        <label>Minimum seats<DenInput name="minimum" type="number" min={1} max={100000} required /></label>
        <label>Commitment through<DenInput name="end" type="date" required /></label>
        <label>Billing interval<DenSelect name="interval"><option value="month">Monthly</option><option value="year">Annual</option></DenSelect></label>
        <label>Collection<DenSelect name="collection"><option value="card">Card link</option><option value="invoice">Invoice, net 30</option></DenSelect></label>
      </fieldset>
      {error ? <p role="alert" className="my-2">{error}</p> : null}
      {quote ? <p className="my-3">{quote.email} · {quote.quantity} seats × ${(quote.unitAmount / 100).toFixed(2)} = ${(quote.quantity * quote.unitAmount / 100).toFixed(2)} USD per {quote.interval} before tax. Commitment through {quote.end}. Billing continues until canceled.</p> : null}
      {result?.issued ? <p role="status">{result.url ? <a className="underline" href={result.url} target="_blank" rel="noreferrer">Open payment link</a> : `Invoice subscription created: ${result.subscriptionId}`}</p>
        : <DenButton type="submit" className="mt-3" size="sm" disabled={busy}>{!quote ? "Preview agreement" : quote.collection === "card" ? "Create payment link" : "Start subscription and invoice customer"}</DenButton>}
    </form>
  </details>;
}
