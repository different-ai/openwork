# Release Changelog Tracker

Internal preparation file for release summaries. This is not yet published to the changelog page or docs.

## v0.18.82

#### Commit
`144f8bc4`

#### Released at
`2026-12-22T01:44:11Z`

#### Title
Pick up where you left off when you reopen the app

#### One-line summary
Desktop reopens your last conversation and lets you type while it starts, and self-hosters get password reset links, SSO setup from the deployment job and security updates.

#### Pull requests
| PR | Audience | Decision | Reason |
|---|---|---|---|
| #8589 | self-hosters | Included | Next.js and mysql2 security updates need new images |
| #8455 | self-hosters | Included | One-time password reset links without email |
| #8590 | desktop users | Included | Electron, Chromium and Node.js security updates |
| #7973 | internal | Omitted | Usage measurement only |
| #8439 | admins | Omitted | Negotiated Enterprise agreements, operator-managed |
| #8584 | admins | Omitted | Running an agent on app events is off until turned on |
| #8581 | internal | Omitted | Model catalog refresh |
| #8579 | desktop users | Omitted | Sorting applies to the opt-in Chat and Projects view |
| #8571 | desktop users | Omitted | Local sandbox work, limited rollout |
| #8574 | internal | Omitted | Usage measurement only |
| #8578 | internal | Omitted | No visible change |
| #8577 | internal | Omitted | No visible change |
| #8572 | desktop users | Omitted | Small alignment fix in the sidebar |
| #8570 | desktop users | Omitted | Chat and Projects is opt-in |
| #8565 | everyone | Omitted | Cloud chats are off by default |
| #8569 | internal | Omitted | Model catalog refresh |
| #8566 | desktop users | Omitted | Parent side chats and Chat and Projects are opt-in |
| #8567 | everyone | Omitted | Narrow Automations fix or limited rollout |
| #8563 | desktop users | Omitted | Small fix to the working indicator |
| #8562 | desktop users | Omitted | Chat and Projects is opt-in |
| #8558 | everyone | Omitted | Cloud chats are off by default |
| #8555 | everyone | Omitted | Cloud chats are off by default |
| #8557 | everyone | Omitted | Cloud chats are off by default |
| #8556 | desktop users | Included | Browser screenshots finish after switching away |
| #8554 | desktop users | Included | Browser tasks keep running when switching chats or tabs |
| #8484 | admins | Omitted | TrueFoundry price and budget detail; covered in its guide |
| #8553 | admins | Omitted | Model defaults by team are off by default |
| #8548 | self-hosters | Omitted | Runner migration work; covered in the self-hosting guides |
| #8550 | admins | Included | Smart Router model order is available to every organization |
| #8538 | self-hosters | Omitted | Runner migration work; covered in the self-hosting guides |
| #8537 | self-hosters | Omitted | Runner migration work; covered in the self-hosting guides |
| #8546 | desktop users | Included | Draft while the workspace connects and return to the last conversation |
| #8534 | admins | Included | Drag models into order in a Smart Router |
| #8545 | self-hosters | Omitted | Runner migration work; covered in the self-hosting guides |
| #8543 | desktop users | Included | Recent messages show while a conversation refreshes |
| #8542 | desktop users | Omitted | Speed work with no change to describe beyond faster chats |
| #8541 | desktop users | Omitted | Placeholder while a chat loads; covered by faster chats |
| #8540 | everyone | Omitted | Workbot connection upkeep with no visible change |
| #8535 | everyone | Omitted | Cloud chats are off by default |
| #8536 | self-hosters | Omitted | Runner migration work; covered in the self-hosting guides |
| #8531 | desktop users | Omitted | Covered by #8546, which turned it on for everyone |
| #8530 | desktop users | Omitted | Covered by #8546, which turned it on for everyone |
| #8528 | desktop users | Omitted | Startup speed work only |
| #8533 | self-hosters | Omitted | Runner migration work; covered in the self-hosting guides |
| #8529 | everyone | Omitted | Narrow Automations fix or limited rollout |
| #8527 | self-hosters | Omitted | Runner migration work; covered in the self-hosting guides |
| #8526 | everyone | Omitted | Cloud chats are off by default |
| #8524 | self-hosters | Omitted | Runner migration work; covered in the self-hosting guides |
| #8521 | desktop users | Omitted | Narrow fix for one Smart Router case |
| #8523 | self-hosters | Omitted | Runner migration work; covered in the self-hosting guides |
| #8519 | admins | Omitted | Small label and layout changes in provider settings |
| #8520 | desktop users | Omitted | Small scroll fix when a notice appears |
| #8518 | desktop users | Included | Long conversations reopen faster at the same place |
| #8517 | desktop users | Included | Local MCP servers sign in with the engine the chat uses |
| #8516 | self-hosters | Included | Rotate SSO credentials without turning sign-in off |
| #8502 | self-hosters | Included | Set up organization SSO from the deployment job |
| #8477 | self-hosters | Included | Supply LiteLLM OAuth settings from job environment variables |
| #8473 | self-hosters | Included | Preview and apply a configuration file from the Den image |
| #8465 | self-hosters | Included | Import LiteLLM Microsoft and company sign-in settings |
| #8509 | everyone | Omitted | Cloud chats are off by default |
| #8505 | everyone | Omitted | Cloud chats are off by default |
| #8508 | desktop users | Included | Models appear after ChatGPT sign-in without a restart |
| #8494 | desktop users | Omitted | Part of the provider controls rollout |
| #8507 | admins | Included | Large member lists load in pages of 50 |
| #8506 | desktop users | Included | First draft survives a visit to Settings |
| #8504 | admins | Omitted | Organization settings in the app are off by default |
| #8312 | admins | Included | A revoked desktop update is no longer installed on quit |
| #8492 | desktop users | Omitted | Part of the provider controls rollout |
| #8503 | everyone | Omitted | Cloud chats are off by default |
| #8501 | everyone | Omitted | Cloud chats are off by default |
| #8498 | everyone | Omitted | Cloud chats are off by default |
| #8499 | everyone | Omitted | Cloud chats are off by default |
| #8496 | everyone | Omitted | Cloud chats are off by default |
| #8491 | desktop users | Omitted | Part of the provider controls rollout |
| #8495 | everyone | Omitted | Cloud chats are off by default |
| #8490 | desktop users | Omitted | Small composer layout fix |
| #8489 | everyone | Omitted | Cloud chats are off by default |
| #8488 | self-hosters | Included | Security updates and a higher minimum Node version |
| #8487 | desktop users | Omitted | Part of the provider controls rollout |
| #8486 | everyone | Omitted | Cloud chats are off by default |
| #8479 | everyone | Omitted | Narrow Automations fix or limited rollout |
| #8485 | desktop users | Omitted | Local sandbox work, limited rollout |
| #8481 | internal | Omitted | Build, test or packaging change |
| #8480 | desktop users | Omitted | Local sandbox work, limited rollout |
| #8478 | everyone | Omitted | Cloud chats are off by default |
| #8411 | admins | Omitted | TrueFoundry price and budget detail; covered in its guide |
| #8476 | everyone | Omitted | Cloud chats are off by default |
| #8474 | everyone | Omitted | Cloud chats are off by default |
| #8472 | everyone | Omitted | Cloud chats are off by default |
| #8471 | everyone | Omitted | Cloud chats are off by default |
| #8470 | everyone | Omitted | Cloud chats are off by default |
| #8468 | everyone | Omitted | Cloud chats are off by default |
| #8469 | desktop users | Omitted | Private-value refinements without a new control |
| #8461 | self-hosters | Omitted | Runner migration work; covered in the self-hosting guides |
| #8467 | everyone | Omitted | Cloud chats are off by default |
| #8466 | everyone | Omitted | Cloud chats are off by default |
| #8464 | everyone | Omitted | Cloud chats are off by default |
| #8462 | everyone | Omitted | Cloud chats are off by default |
| #8459 | everyone | Omitted | Cloud chats are off by default |
| #8457 | everyone | Omitted | Cloud chats are off by default |
| #8456 | everyone | Omitted | Cloud chats are off by default |
| #8453 | desktop users | Omitted | Private-value refinements without a new control |
| #8429 | internal | Omitted | No visible change |
| #8428 | desktop users | Included | Chat explains oversized requests and daily limits |
| #8434 | admins | Omitted | Negotiated Enterprise agreements, operator-managed |
| #8435 | admins | Omitted | Negotiated Enterprise agreements, operator-managed |
| #8432 | self-hosters | Omitted | Runner migration work; covered in the self-hosting guides |
| #8433 | admins | Omitted | Negotiated Enterprise agreements, operator-managed |
| #8440 | desktop users | Omitted | Private-value refinements without a new control |
| #8430 | everyone | Omitted | Sign-in load reduction with no visible change |
| #8427 | admins | Included | Retrying checkout reopens the same payment page |
| #8422 | internal | Omitted | No visible change |
| #8423 | internal | Omitted | No visible change |

#### Behavior changes and removals
- The desktop app reopens the last local conversation in the workspace instead of starting on an empty task.
- Standalone installations need Node 24.24.0 or later within Node 24.
- `openwork config diff` and `openwork config deploy` exit with code 2 when they find or apply changes.
- A desktop update that the organization has revoked is no longer installed when the app quits.

#### Lines of code changed since previous release
179661 lines changed since `v0.18.81` (168605 insertions, 11056 deletions).
