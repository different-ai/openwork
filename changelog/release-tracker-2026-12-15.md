# Release Changelog Tracker

Internal preparation file for release summaries. This is not yet published to the changelog page or docs.

## v0.18.81

#### Commit
`83b3dcb6`

#### Released at
`2026-12-15T18:34:14Z`

#### Title
Keep your tools up to date after a connection drops

#### One-line summary
Desktop restores tool updates after a dropped connection and stops retrying spending-limit errors, while the self-hosted API avoids an idle connection race.

#### Pull requests
| PR | Audience | Decision | Reason |
|---|---|---|---|
| #8424 | desktop users | Included | Restores dropped tool-list subscriptions and refreshes missed changes |
| #8421 | self-hosters | Included | Prevents a race between idle API connections and the managed AWS load balancer |
| #8417 | desktop users | Omitted | Cloud chat rollout is off by default |
| #8407 | desktop users | Omitted | Faster reopening is limited to Cloud chats during rollout |
| #8418 | desktop users | Omitted | Compact activity is an opt-in view |
| #8416 | desktop users | Included | Checks for existing access before asking for a key |
| #8415 | desktop users | Omitted | Suggestions are part of the limited onboarding rollout |
| #8414 | desktop users | Included | Stops retrying denied requests and offers usage actions |
| #8413 | admins | Included | Stops using unverified or stale TrueFoundry route prices |
| #8410 | self-hosters | Omitted | Telemetry delivery diagnostics only |
| #8412 | self-hosters | Included | Database and TLS failures are diagnosed before authentication starts |
| #8409 | everyone | Included | Corrects password labels and single-organization invite verification |
| #8408 | internal | Omitted | Telemetry categorization only |
| #8393 | self-hosters | Omitted | Gateway API routing examples and guide clarifications only |
| #8403 | website visitors | Included | Network guide lists AI Gateway outbound addresses |
| #8401 | desktop users | Included | Avoids redundant private-value requests |
| #8400 | desktop users | Omitted | Cross-surface Cloud chats are off by default |
| #8399 | admins | Omitted | IP change email notifications are off by default |
| #8397 | admins | Included | Enterprise card checkout and plan switching where configured |
| #8398 | everyone | Omitted | Guided onboarding and access requests are off by default |
| #8396 | admins | Omitted | Provider audience controls are off by default |
| #8392 | admins | Omitted | New Vertex access selection is off by default |
| #8395 | everyone | Omitted | Agent guidance change rather than a new control |
| #8390 | admins | Omitted | Provider audience controls are off by default |
| #8389 | desktop users | Omitted | Private-value tool registration after sign-in is limited to enabled workspaces |
| #8387 | internal | Omitted | Release operator rollback guard only |
| #8386 | desktop users | Omitted | Provider audience controls are off by default |

#### Behavior changes and removals
- Desktop V2 automatically reopens catalog subscriptions and refreshes server tools after a stream drops. The API now keeps idle HTTP connections for 360 seconds instead of 120 seconds.
- A provider spending-limit denial stops retries. Unverified or retired private route prices are not reused.
- Where card checkout is configured, admins can start Enterprise or switch from Team in Billing. Annual contracts are still available.
- The upgrade adds the connector access request table. Rollback to a desktop release older than v0.18.80 is not supported for the newer remote-session journal.

#### Lines of code changed since previous release
75095 lines changed since `v0.18.80` (72360 insertions, 2735 deletions).
