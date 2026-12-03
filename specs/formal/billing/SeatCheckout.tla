---------------------------- MODULE SeatCheckout ----------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS Deliveries, Baseline, UseSessionKey
ASSUME /\ IsFiniteSet(Deliveries)
       /\ Baseline \in 1..4
       /\ UseSessionKey \in BOOLEAN

VARIABLES phase, known, stripeCreated, denSubscription, invite,
          denQuantity, stripeQuantity, quantityRead, desired, syncPhase

checkout == <<phase, known, stripeCreated, denSubscription>>
lifecycle == <<invite>>
quantity == <<denQuantity, stripeQuantity, quantityRead, desired, syncPhase>>
vars == <<checkout, lifecycle, quantity>>

None == "none"
Syncers == Deliveries \cup {"member-hook"}
QuantityRange == 0..(Baseline + 1)
BillableUsers == Baseline + (IF invite \in {"pending", "accepted"} THEN 1 ELSE 0)

Init ==
  /\ phase = [d \in Deliveries |-> "ready"]
  /\ known = [d \in Deliveries |-> None]
  /\ stripeCreated = {}
  /\ denSubscription = None
  /\ invite = "absent"
  /\ denQuantity = 0
  /\ stripeQuantity = 0
  /\ quantityRead = [s \in Syncers |-> 0]
  /\ desired = [s \in Syncers |-> 0]
  /\ syncPhase = [s \in Syncers |-> "idle"]

TypeOK ==
  /\ phase \in [Deliveries -> {"ready", "can-create", "stripe-committed", "can-track", "done"}]
  /\ known \in [Deliveries -> (Deliveries \cup {None})]
  /\ stripeCreated \subseteq Deliveries
  /\ denSubscription \in Deliveries \cup {None}
  /\ invite \in {"absent", "pending", "accepted", "expired", "canceled"}
  /\ denQuantity \in QuantityRange
  /\ stripeQuantity \in QuantityRange
  /\ quantityRead \in [Syncers -> QuantityRange]
  /\ desired \in [Syncers -> QuantityRange]
  /\ syncPhase \in [Syncers -> {"idle", "await-row", "row-read", "count-first", "count-read", "stripe-written"}]

OneSubscriptionPerSession == Cardinality(stripeCreated) <= 1
DenTracksStripeSubscription == denSubscription = None \/ denSubscription \in stripeCreated

\* ee/apps/den-api/src/stripe-billing.ts: createSeatSubscriptionFromSetupCheckoutSession;
\* active primary-row check shared by syncSeatCheckoutSession and applyStripeWebhookEvent.
CheckTracked(d) ==
  /\ phase[d] = "ready"
  /\ phase' = [phase EXCEPT ![d] = IF denSubscription = None THEN "can-create" ELSE "done"]
  /\ UNCHANGED <<known, stripeCreated, denSubscription, lifecycle, quantity>>

\* ee/apps/den-api/src/stripe-billing.ts: createSeatSubscriptionFromSetupCheckoutSession;
\* subscriptions.create with key openwork-seat-subscription-${session.id}. Externally
\* committed before Den gets a response. The first delivery labels the Stripe ID.
StripeCreate(d) ==
  /\ phase[d] = "can-create"
  /\ LET cached == UseSessionKey /\ stripeCreated /= {}
         id == IF cached THEN CHOOSE i \in stripeCreated : TRUE ELSE d
     IN /\ stripeCreated' = stripeCreated \cup {id}
        /\ known' = [known EXCEPT ![d] = id]
  /\ phase' = [phase EXCEPT ![d] = "stripe-committed"]
  /\ UNCHANGED <<denSubscription, lifecycle, quantity>>

\* ee/apps/den-api/src/stripe-billing.ts: createSeatSubscriptionFromSetupCheckoutSession;
\* Stripe responds to subscriptions.create or the response is lost before the upsert.
ReceiveCreate(d) ==
  /\ phase[d] = "stripe-committed"
  /\ phase' = [phase EXCEPT ![d] = "can-track"]
  /\ UNCHANGED <<known, stripeCreated, denSubscription, lifecycle, quantity>>

\* ee/apps/den-api/src/stripe-billing.ts: createSeatSubscriptionFromSetupCheckoutSession;
\* create request fails locally after remote commit. A different slot can redeliver.
LoseCreateResponse(d) ==
  /\ phase[d] = "stripe-committed"
  /\ phase' = [phase EXCEPT ![d] = "done"]
  /\ known' = [known EXCEPT ![d] = None]
  /\ UNCHANGED <<stripeCreated, denSubscription, lifecycle, quantity>>

\* ee/apps/den-api/src/stripe-billing.ts: writeOrgSubscriptionFromStripe;
\* inserts/upserts the org/type row using the create response (quantity zero).
TrackSeat(d) ==
  /\ phase[d] = "can-track"
  /\ phase' = [phase EXCEPT ![d] = "done"]
  /\ denSubscription' = known[d]
  /\ denQuantity' = 0
  /\ syncPhase' = [syncPhase EXCEPT ![d] = "await-row"]
  /\ UNCHANGED <<known, stripeCreated, lifecycle, stripeQuantity, quantityRead, desired>>

\* ee/apps/den-api/src/routes/org/invitations.ts: createInvitationAction;
\* transaction writes the pending invitation and its placeholder member together.
SaveInvitation ==
  /\ invite \in {"absent", "expired", "canceled"}
  /\ invite' = "pending"
  /\ UNCHANGED <<checkout, quantity>>

\* ee/apps/den-api/src/orgs.ts: acceptInvitation;
\* the ordinary new invitee joins using the existing placeholder member.
AcceptInvitation ==
  /\ invite = "pending"
  /\ invite' = "accepted"
  /\ UNCHANGED <<checkout, quantity>>

\* ee/apps/den-api/src/billing-users.ts: billingUserCondition;
\* the pending row ceases to count at expiresAt even before a sweep.
ExpireInvitation ==
  /\ invite = "pending"
  /\ invite' = "expired"
  /\ UNCHANGED <<checkout, quantity>>

\* ee/apps/den-api/src/routes/org/invitations.ts: cancelInvitationAction;
\* commit of canceled status, before subsequent placeholder removal.
CancelInvitation ==
  /\ invite \in {"pending", "expired"}
  /\ invite' = "canceled"
  /\ UNCHANGED <<checkout, quantity>>

\* ee/apps/den-api/src/stripe-billing.ts: upsertOrgSubscriptionFromStripe (returned row)
\* or syncOrganizationBillingQuantities (primary read on a member hook/expiry sweep).
ReadSeatQuantity(s) ==
  /\ denSubscription /= None
  /\ syncPhase[s] = IF s = "member-hook" THEN "idle" ELSE "await-row"
  /\ syncPhase' = [syncPhase EXCEPT ![s] = "row-read"]
  /\ quantityRead' = [quantityRead EXCEPT ![s] = denQuantity]
  /\ UNCHANGED <<checkout, lifecycle, denQuantity, stripeQuantity, desired>>

\* ee/apps/den-api/src/billing-users.ts: getOrganizationBillingQuantities and
\* billing-quantities.ts: calculateOrganizationBillingQuantities (seat chargeable = users).
ReadBillingUsers(s) ==
  /\ syncPhase[s] = "row-read" \/ (s = "member-hook" /\ syncPhase[s] = "idle")
  /\ syncPhase' = [syncPhase EXCEPT ![s] = IF @ = "row-read" THEN "count-read" ELSE "count-first"]
  /\ desired' = [desired EXCEPT ![s] = BillableUsers]
  /\ UNCHANGED <<checkout, lifecycle, denQuantity, stripeQuantity, quantityRead>>

\* ee/apps/den-api/src/stripe-billing.ts: syncOrganizationBillingQuantities;
\* its count and primary-row reads are issued in parallel, so count can come first.
ReadSeatAfterCount ==
  /\ syncPhase["member-hook"] = "count-first"
  /\ syncPhase' = [syncPhase EXCEPT !["member-hook"] = IF denSubscription = None THEN "idle" ELSE "count-read"]
  /\ quantityRead' = [quantityRead EXCEPT !["member-hook"] = denQuantity]
  /\ UNCHANGED <<checkout, lifecycle, denQuantity, stripeQuantity, desired>>

\* ee/apps/den-api/src/stripe-billing.ts: syncSubscriptionQuantity;
\* no Stripe call when this attempt's row and count snapshots agree.
SkipQuantityWrite(s) ==
  /\ syncPhase[s] = "count-read"
  /\ quantityRead[s] = desired[s]
  /\ syncPhase' = [syncPhase EXCEPT ![s] = "idle"]
  /\ UNCHANGED <<checkout, lifecycle, denQuantity, stripeQuantity, quantityRead, desired>>

\* ee/apps/den-api/src/stripe-billing.ts: syncSubscriptionQuantity;
\* Stripe subscriptionItems.update sends an absolute quantity, with create_prorations.
WriteStripeQuantity(s) ==
  /\ syncPhase[s] = "count-read"
  /\ quantityRead[s] /= desired[s]
  /\ stripeQuantity' = desired[s]
  /\ syncPhase' = [syncPhase EXCEPT ![s] = "stripe-written"]
  /\ UNCHANGED <<checkout, lifecycle, denQuantity, quantityRead, desired>>

\* ee/apps/den-api/src/stripe-billing.ts: syncSubscriptionQuantity;
\* SQL quantity write only after Stripe responds successfully.
WriteDenQuantity(s) ==
  /\ syncPhase[s] = "stripe-written"
  /\ denQuantity' = desired[s]
  /\ syncPhase' = [syncPhase EXCEPT ![s] = "idle"]
  /\ UNCHANGED <<checkout, lifecycle, stripeQuantity, quantityRead, desired>>

\* ee/apps/den-api/src/stripe-billing.ts: syncSubscriptionQuantity;
\* no SQL write if Stripe's committed quantity update is not acknowledged to Den.
LoseQuantityResponse(s) ==
  /\ syncPhase[s] = "stripe-written"
  /\ syncPhase' = [syncPhase EXCEPT ![s] = "idle"]
  /\ UNCHANGED <<checkout, lifecycle, denQuantity, stripeQuantity, quantityRead, desired>>

Next ==
  \/ \E d \in Deliveries : CheckTracked(d) \/ StripeCreate(d) \/ ReceiveCreate(d)
                            \/ LoseCreateResponse(d) \/ TrackSeat(d)
  \/ SaveInvitation \/ AcceptInvitation \/ ExpireInvitation \/ CancelInvitation
  \/ ReadSeatAfterCount
  \/ \E s \in Syncers : ReadSeatQuantity(s) \/ ReadBillingUsers(s) \/ SkipQuantityWrite(s)
                        \/ WriteStripeQuantity(s) \/ WriteDenQuantity(s) \/ LoseQuantityResponse(s)

Spec == Init /\ [][Next]_vars
=============================================================================
