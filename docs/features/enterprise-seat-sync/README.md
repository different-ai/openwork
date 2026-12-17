# Enterprise contract seat sync

`enterpriseSeatSync` · Cloud only · Owner: reachjalil · Off by default

Use only for negotiated, monthly, per-person card agreements that explicitly bill the joined headcount at renewal. This does not change self-serve Team or Enterprise, Web, Models, plan access, or payment collection. It does not settle past differences. Do not enable for fixed commitments, true-ups, immediate prorations, or contracts with seat caps.

## Before enabling one organization

1. Confirm the signed minimum and billing policy. Compare Den's joined members, excluding removed, sponsored and setup members, with the live Stripe item and the upcoming invoice. Check for other customers, subscriptions, unfinished checkouts, outstanding balances and manual invoices. Resolve conflicts separately; never infer a contract from the workspace tier.
2. On a test agreement, verify the Stripe subscription is tagged with `org_id`, `subscription_type=enterprise`, a positive `minimum_users`, and `seat_sync_price_id` equal to the approved negotiated price ID. Do not reuse a self-serve price. The floor alone does not authorize quantity changes.
3. Enable only for the test organization in Features. Link the test subscription, invite a person, accept, provision and remove via SCIM, then replay events. Compare the upcoming invoice to the expected quantity: the greater of joined people and the minimum. Check that no new subscription, invoice, proration line or payment appears. Repeat with a second plan and with an unpaid latest invoice: both must skip. Test a renewal in Stripe test mode before authorizing a live rollout.

## Operation and rollback

Subscription events, membership changes and a daily sweep check the current Stripe state. Monitor the enterprise seat sync failure logs and compare quantities before renewal. The update sets an absolute quantity with prorations disabled; existing pending invoice items or past charges are not reversed. Turning the feature off stops new writes after in-flight work finishes. Verify the actual Stripe quantity and upcoming invoice separately; switching off does not undo a previous update. Do not enable globally.
