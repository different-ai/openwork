import type Stripe from "stripe"
import type { PlanChangeConfirmation } from "@openwork/types/den/billing-plans"

export type PlanChangeRefusal = "no_plan_subscription" | "payment_pending" | "same_plan" | "unknown_plan_price" | "no_paid_seats" | "preview_changed"

export class PlanChangeError extends Error {
  constructor(readonly reason: PlanChangeRefusal) {
    super(`stripe_plan_change_${reason}`)
    this.name = "PlanChangeError"
  }
}

type SwitchInput = {
  subscription: string
  customer: string
  item: Pick<Stripe.SubscriptionItem, "id" | "quantity" | "current_period_start" | "current_period_end">
  priceId: string
}

export async function quoteCardSwitch(stripe: Stripe, input: SwitchInput, confirmation?: PlanChangeConfirmation) {
  const { item, subscription, customer, priceId } = input
  const people = item.quantity
  if (!people || people < 1) throw new PlanChangeError("no_paid_seats")
  const now = Math.floor(Date.now() / 1000)
  const prorationDate = confirmation?.prorationDate ?? now
  const expired = prorationDate > now || now - prorationDate > 5 * 60
  const outsidePeriod = prorationDate < item.current_period_start || prorationDate >= item.current_period_end
  if (confirmation && (confirmation.people !== people || expired || outsidePeriod)) {
    throw new PlanChangeError("preview_changed")
  }
  const details = {
    items: [{ id: item.id, price: priceId, quantity: people }],
    proration_behavior: "always_invoice" as const,
    proration_date: prorationDate,
  }
  const invoice = await stripe.invoices.createPreview({ customer, subscription, subscription_details: details })
  const amountDueNow = invoice.amount_due
  const outstandingDebt = Math.max(0, invoice.starting_balance)
  const creditAmount = Math.max(0, -invoice.total - outstandingDebt)
  if (confirmation && (confirmation.amountDueNow !== amountDueNow || confirmation.creditAmount !== creditAmount)) {
    throw new PlanChangeError("preview_changed")
  }
  return { details, amounts: { people, prorationDate, amountDueNow, creditAmount } }
}

export async function applyCardSwitch(stripe: Stripe, input: SwitchInput, confirmation: PlanChangeConfirmation) {
  const { details } = await quoteCardSwitch(stripe, input, confirmation)
  return stripe.subscriptions.update(input.subscription, { ...details, payment_behavior: "pending_if_incomplete" })
}
