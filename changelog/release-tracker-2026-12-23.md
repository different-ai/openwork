# Release Changelog Tracker

Internal preparation file for release summaries. This is not yet published to the changelog page or docs.

## v0.18.83

#### Commit
`1ad0862f`

#### Released at
`2026-12-23T00:39:24Z`

#### Title
Clearer Slack messages, with charts and files in the thread

#### One-line summary
OpenWork can post charts, share generated files in the original Slack thread and avoid duplicate posts.

#### Pull requests
| PR | Audience | Decision | Reason |
|---|---|---|---|
| #8618 | admins | Omitted | Agents are in private alpha |
| #8617 | admins | Omitted | Organization secrets are off by default |
| #8616 | self-hosters | Omitted | Internal hosting layout for worker services |
| #8614 | admins | Omitted | Agents are in private alpha |
| #8612 | Slack users | Included | No duplicate posts, and partial deliveries are reported |
| #8611 | Slack users | Included | Share a generated PNG or CSV in the original thread |
| #8610 | Slack users | Included | Send an earlier draft to a teammate by DM |
| #8609 | admins | Omitted | Platform operator control for dedicated Enterprise deployments |
| #8599 | admins | Included | Fewer rollout switches; Cloud features stay on |
| #8605 | Slack users | Included | Charts and clearer tables in Slack messages |
| #8602 | admins | Included | Guide for enabling Slack uploads |
| #8604 | admins | Omitted | Agents are in private alpha |
| #8603 | Slack users | Included | Separate sends and clear options when a send is blocked |
| #8594 | admins | Omitted | Named model profiles are off by default |
| #8438 | admins | Omitted | Payment grace periods are opt-in |
| #8591 | admins | Included | Organization settings readable in dark mode |

#### Behavior changes and removals
- Cloud administrators see 22 fewer rollout switches. Members keep the features those switches controlled.

#### Lines of code changed since previous release
38770 lines changed since `v0.18.82` (37822 insertions, 948 deletions).
