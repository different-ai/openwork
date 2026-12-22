import type Stripe from "stripe"
import { normalizePlanEndDate, utcDate } from "./organization-plan.js"

export async function requireContractPortal(stripe: Stripe, configuration: string | undefined) {
  if (!configuration?.startsWith("bpc_")) throw new Error("contract_portal_unavailable")
  const portal = await stripe.billingPortal.configurations.retrieve(configuration)
  const features = portal.features
  if (!portal.active || portal.is_default || features.subscription_cancel.enabled || features.subscription_update.enabled
    || !features.invoice_history.enabled || !features.payment_method_update.enabled) throw new Error("contract_portal_unavailable")
  return portal.id
}

export async function contractPortal(stripe: Stripe, input: {
  organizationId: string
  customer: string
  subscriptionId: string
}, today = utcDate(new Date())) {
  const subscription = await stripe.subscriptions.retrieve(input.subscriptionId)
  const metadata = subscription.metadata
  if (subscription.customer !== input.customer || metadata.org_id !== input.organizationId
    || !["enterprise", "openwork_enterprise"].includes(metadata.subscription_type ?? "")) throw new Error("contract_portal_unavailable")
  if (!metadata.commitment_end && !metadata.contract_portal_id) return undefined
  const end = normalizePlanEndDate(metadata.commitment_end)
  if (!end) throw new Error("contract_portal_unavailable")
  if (end < today) return undefined
  return requireContractPortal(stripe, metadata.contract_portal_id)
}
