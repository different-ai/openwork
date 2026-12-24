# Reliable provider sign-in status checks

- Feature key: `providerOauthPollSingleFlight`
- Deployments: Cloud and self-hosted
- Owner: `benjaminshafii`

While AI Providers is waiting for a sign-in, this change lets a slow catalog
refresh finish before starting the next status check. Without the guard, each
check can invalidate the result of an earlier check that is still running.
No dialog controls or wording change, and OAuth authorization and callbacks are
unchanged. Other settings refreshes are not serialized by this flag.

To verify, finish a provider sign-in with a catalog refresh that takes more
than two seconds. A timer tick while that refresh is pending should not start
another poll; once the connected provider is published, the modal should close
as usual. If the catalog still says pending, the next tick should retry.

The feature is off by default. Turning it off restores the previous polling
cadence without aborting requests or changing stored connection state. Watch
whether the modal closes once the provider is listed and whether the first
refresh still runs immediately on entry. Usage is recorded for the guarded
polling path.
