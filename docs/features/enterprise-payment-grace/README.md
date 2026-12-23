# Enterprise payment grace period

`enterprisePaymentGrace` · Cloud only · Owner: reachjalil · Off by default

Only use for an explicitly linked Enterprise card agreement. The organization rollout and a Stripe subscription metadata value `access_grace_days` of 1 through 90 are both required. There is no assumed grace period. Get approval for the policy and verify that the billing owner can still sign in without Enterprise entitlements before enabling. Do not enable globally or for a workspace that depends on Enterprise-only sign-in to recover.

The first verified overdue or canceled state starts a clock. A later daily check must find the same issue after the full grace period before changing the plan to Free. A new invoice starts a separate clock. No charge, refund, member deletion, or subscription change is made. An active subscription with a paid latest invoice restores the original Enterprise plan. An administrator's later manual plan takes precedence.

Test in Stripe test mode with a linked test organization, a failed card, a retried event, payment recovery and cancellation. Confirm access stays unchanged during grace, the original seat limit returns on recovery and self-serve plans are unaffected. Inspect daily reconciliation warnings and verify alert delivery before enabling. Configure internal alerts separately via `STRIPE_ENTERPRISE_ALERT_SLACK_WEBHOOK` and shared Redis.

Switch off to stop enforcement and restore affected agreements on the next successful check. Confirm the plan and sign-in afterward. Switching off cannot reverse invoices or reactivate a canceled Stripe subscription. For urgent recovery, a platform admin can explicitly restore a manual Enterprise grant.
