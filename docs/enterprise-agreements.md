# Enterprise agreement billing

These admin actions are for Cloud workspaces with a manually granted Enterprise plan. They do not replace self-serve Enterprise. Keep the manual plan's membership limit consistent with the agreement. It is not the billed minimum.

## Before using either action

Use Stripe test mode first. Check for payments and commitments outside Stripe, duplicate customers, active subscriptions and pending invoices. The customer and subscription must carry the same `org_id` as the workspace. Create a dedicated, non-default Stripe portal configuration with invoice history and payment method updates on, cancellation and subscription updates off. The portal applies to the whole Stripe customer: check other products first. A commitment end date is inclusive in UTC. It does not automatically cancel the subscription.

## Existing subscription

Use **Link an existing Stripe agreement**. The subscription must already be tracked for that workspace as `enterprise` and have a paid latest invoice, one licensed per-unit price, and subscription metadata `subscription_type=enterprise`, `org_id`, `minimum_users`, `commitment_end` (YYYY-MM-DD) and `contract_portal_id`. Check the price and dates against the signed agreement before confirming. Linking writes only to Den and preserves the member limit. Do not create a second payment link to resolve a failed preview.

## New agreement

Use **New Enterprise agreement** only when no plan is already billing the workspace. Use an existing Stripe customer with a billing email and a separate monthly or annual recurring USD price tagged `openwork_product=enterprise_contract`. Enter the restricted portal, signed minimum, end date and collection terms. The preview counts joined people or the minimum, whichever is higher. It shows the recurring subtotal before tax, not a final invoice.

**Card link** creates a hosted checkout. Share the link only with the authorized buyer. **Invoice** creates a subscription with 30-day invoice terms; Stripe can send the invoice immediately. Do not issue both. A confirmed request reserves the workspace for 25 hours to prevent a second submission. If the response is lost, inspect Stripe before retrying. Wait for payment and the webhook, then use the existing subscription action to link the entitlement.

Neither action opts the workspace into automatic quantity changes. See [seat synchronization](features/enterprise-seat-sync/README.md) separately. If a customer cancels or a bill fails, review their agreement before changing access. Reverting code does not cancel Stripe subscriptions, retract invoices, or refund a payment.
