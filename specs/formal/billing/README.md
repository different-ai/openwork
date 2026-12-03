# Seat checkout and invitation billing

**Promise:** A legitimate completed seat-setup checkout creates at most one Stripe subscription for that session, even if Den's webhook and checkout-sync paths overlap or the first create response is lost. `TypeOK` checks state domains; `DenTracksStripeSubscription` checks that a tracked Den ID corresponds to a Stripe create in the model.

Reviewed against `41de1043ce76429f099782ed00d84442925ea0cd`. Both callers go through `createSeatSubscriptionFromSetupCheckoutSession` in `ee/apps/den-api/src/stripe-billing.ts`. They read the active seat row before calling Stripe, so the guard alone does not serialize them. The create call uses `openwork-seat-subscription-${session.id}`. `writeOrgSubscriptionFromStripe` upserts the row; `ee/packages/den-db/src/schema/subscriptions.ts` declares unique indexes on subscription ID and on organization/type. The SQL indexes constrain Den rows, not Stripe objects.

## Run

From `specs/formal/billing/`:

```sh
export PATH=/opt/homebrew/opt/node@24/bin:$PATH
pnpm dlx everystate@0.4.1 -json SeatCheckout.tla
pnpm dlx everystate@0.4.1 -json -config SeatCheckoutNoKey.cfg SeatCheckout.tla
```

| Configuration | Exit | Generated / distinct | Depth |
| --- | ---: | ---: | ---: |
| `SeatCheckout.cfg` | 0 | 1,631,915 / 357,566 | 38 |
| `SeatCheckoutNoKey.cfg` | 12 | 95 / 58 before failure | 5 |

In the failing mutation, the webhook sees no active Den row and Stripe commits its create. Before Den receives the response and writes its row, checkout-sync also sees no active row. Without the shared key, Stripe commits a second subscription for the same session, violating `OneSubscriptionPerSession`. This mutation does not change or run the real service without its key.

## Runtime trace

`record-seat-checkout.mts` runs the real Den webhook and checkout-sync functions, Stripe SDK request serialization, invitation HTTP routes, and a disposable MySQL schema. A loopback Stripe fixture implements the assumed idempotency behavior; no live Stripe endpoints or credentials are used. From the repo root, point `DEN_API_TEST_MYSQL_URL` at disposable loopback MySQL and run:

```sh
export PATH=/opt/homebrew/opt/node@24/bin:$PATH
pnpm --filter @openwork-ee/den-api exec node --conditions=development --import tsx \
  ../../../specs/formal/billing/record-seat-checkout.mts \
  ../../../specs/formal/billing/seat-checkout.trace.jsonl
```

From `specs/formal/billing/`, check the captured trace:

```sh
pnpm dlx everystate@0.4.1 conform -hidden 4 -trace seat-checkout.trace.jsonl SeatCheckout.tla
```

All 11 observations matched. Both attempts passed the primary-row guard and sent the same create key; the Stripe fixture returned one subscription ID. Den retained one seat row at quantity two. Both checkout paths did send a `create_prorations` item update to quantity two: idempotent subscription creation does **not** imply exactly one quantity request, and this test does not establish how many prorations Stripe would generate. Accepting the pending invitation kept the count at two and did not send a third quantity update. The trace records HTTP/SQL boundary observations; `-hidden 4` allows unlogged create-response receipt, upsert, row read, and count read. It covers this run, not Stripe behavior or every interleaving in Den.

## Bounds and limitations

One organization, one completed setup session, two delivery slots (one webhook and one checkout-sync call), one existing joined owner, one additional invitation/member slot, one reusable membership sync slot, and one post-create sync per completion. Quantities range from zero (initial create) to two. Invitation creation/reactivation, acceptance, expiry, and cancellation interleave with quantity reads and writes. Pending unexpired invitations and joined members count; acceptance of the existing placeholder does not add a second user. The membership sync slot abstracts a hook from `organization-member-hooks.ts` or a sweep from `billing-invitation-expiry.ts`; its scheduling is nondeterministic, not a guarantee that a hook runs. The primary row and user count can be read in either order for that slot. Stripe quantity update and Den SQL quantity update are separate steps.

The model assumes Stripe retains the key throughout the two deliveries and coalesces identical successful creates into one object with the original response. It does not prove provider semantics, progress, quantity convergence, price or proration amounts, or uniqueness across **different** sessions. It omits key expiry, pre-existing/inactive subscription replacement, subscription update webhooks, other products, plan/permission policy, exact expiry-sweep timing, multiple concurrent membership hooks, and replica lag. No product billing or entitlement behavior was changed.
