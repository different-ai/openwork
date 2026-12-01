# Provider OAuth connection-status polling

**Promise:** One mounted OAuth dialog does not start another interval-driven provider catalog refresh while its previous poll is pending. `TypeOK` checks the state bounds; `NoFalseConnection` checks that the modeled catalog never publishes a connection before the provider exposes it.

From this directory, run:

```sh
PATH=/opt/homebrew/opt/node@24/bin:$PATH pnpm dlx everystate@0.4.1 -json ProviderOAuthPoll.tla
PATH=/opt/homebrew/opt/node@24/bin:$PATH pnpm dlx everystate@0.4.1 -json -config ProviderOAuthPollOverlap.cfg ProviderOAuthPoll.tla
```

| Config | Result | Generated / distinct | Depth |
| --- | --- | ---: | ---: |
| Single-flight | Exit 0, all invariants hold | 216 / 101 | 14 |
| Overlap (legacy interval behavior) | Exit 12, `OneOutstandingPoll` | 7 / 6 before stopping | 4 |

The shortest failing trace is `Init → EnterOAuthView → BeginPoll → BeginPoll`: the immediate check starts, its response is still pending at the next timer tick, and both checks are now in flight. At base `41de1043ce`, `ProviderAuthModal`'s `startProviderPolling` interval captures the `pollProviders` closure from the initial render, including `pollingBusy = false`. `setPollingBusy(true)` updates a later render but not the captured value. The provider store's `refreshProviders` allocates a newer generation at each start and ignores publications from earlier generations. Repeated slow checks can therefore fail to publish a connected provider even after sign-in has completed. The off-by-default `providerOauthPollSingleFlight` flag makes periodic checks consult a synchronous in-flight count; it does not change how connections are established. The component regression controls interval ticks and promise settlement without wall-clock waiting.

**Bounds and assumptions:** One mounted modal, one provider, at most two visits to the waiting view and four poll starts across those visits. A pending request can outlive view exit; failure can release its slot and permit a later retry. Connection visibility is monotone (no disconnect modeled); a successful current-generation read observes it at settlement. Leaving the view may be dismissal, navigation, or the connected-prop effect. Effect scheduling is abstracted as enable/disable, without exact deadlines or fairness. This checks safety, not eventual connection or UI conformance. Other refresh callers (including the close handler and callback-triggered refreshes), separate mounts, feature-flag changes, provider/workspace switches, caches, OAuth protocol and credential handling are outside the model. In particular the flag does not serialize the OAuth callback retry loop.
