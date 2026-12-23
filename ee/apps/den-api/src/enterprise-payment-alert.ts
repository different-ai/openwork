import { createHash } from "node:crypto"

export async function alertEnterprisePaymentFailure(input: {
  webhook: string
  invoice: { id: string; status: string | null; amount_remaining: number; livemode: boolean }
  latestInvoiceId: string | null
  cache: { claim(key: string): Promise<boolean>; release(key: string): Promise<void> }
  send: (url: string, init: RequestInit) => Promise<Response>
}) {
  const { invoice, webhook } = input
  if (invoice.id !== input.latestInvoiceId || !/^in_[a-zA-Z0-9]+$/.test(invoice.id)
    || invoice.status !== "open" || invoice.amount_remaining <= 0) return
  if (!/^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/.test(webhook)) {
    throw new Error("billing_alert_destination_invalid")
  }
  const key = createHash("sha256").update(`${invoice.livemode}:${invoice.id}`).digest("hex")
  if (!await input.cache.claim(key)) return
  try {
    const mode = invoice.livemode ? "" : "test/"
    const text = `${invoice.livemode ? "" : "[Test] "}Enterprise payment failed. Review the open invoice in Stripe: https://dashboard.stripe.com/${mode}invoices/${invoice.id}`
    const response = await input.send(webhook, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(4000), headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, unfurl_links: false, unfurl_media: false }),
    })
    if (!response.ok) throw new Error("billing_alert_rejected")
  } catch {
    await input.cache.release(key)
    throw new Error("billing_alert_delivery_failed")
  }
}
