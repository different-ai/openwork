# Notifications (`notify`)

`notify` is included on Cloud and opt-in on self-hosted deployments. Owner: `benjaminshafii`.

A chat, an Automation, an agent or the `openwork` command can send the person it runs for a short message. With permission, a sender can also notify other members or everyone in the organization. Den keeps the message in each recipient's OpenWork notification list and can also deliver it as a desktop banner, a Slack DM from the OpenWork app, or an email.

Before this, the only way to be told about something from an Automation was a Slack DM from the OpenWork Slack app. That needed the app installed in the workspace and did nothing for people without it.

## How it works

```
notifyMe / openwork notify me
    → POST /v1/notifications → signed-in person ────────────────────┐
                                                                    │
notifyMembers / openwork notify member or everyone                   │
    → POST /v1/notifications/members                                 │
    → check permission, find members, check sender limits ──────────┤
                                                                    ▼
                  For each recipient: check limits and duplicates, then store
                           │
                           └─→ desktop banner, Slack DM or email if requested
```

| Field | Meaning |
|---|---|
| `message` | What happened and what to do. Required. |
| `title` | A short headline; defaults to the first line. |
| `link` | An `https` link to where the person acts. |
| `level` | `inbox` (default): kept in the list only. `interrupt`: delivered somewhere now. |
| `via` | `auto` (default), or the destinations the person asked for: `desktop`, `slack`, `email`. |
| `key` | A stable name such as `build:main`; the same key is delivered once a day. |

**Who decides.** The sender decides whether to notify and how loudly. An agent is told that saying nothing is the normal outcome. Den only enforces hard limits.

**Where it goes.**
- Named destinations are used exactly as asked, at any level.
- With `auto`, an `inbox` message goes nowhere else.
- With `auto`, an `interrupt` goes to an online desktop (one that checked in during the last five minutes). With no desktop online, it goes to a Slack DM, and if Slack can't be used, to email.

**What the sender is told.** For a send to members or everyone, the response counts who got the message in their OpenWork notification list, who already had it and who was over their limit. Each delivery to desktop, Slack or email reports `sent`, `queued` (the desktop shows it when it next checks) or `skipped`, with a reason:

| Reason | Meaning |
|---|---|
| `desktop_offline` | No desktop is online; it shows when the app opens, within a day. |
| `slack_app_not_installed` | The OpenWork Slack app isn't installed in the workspace. |
| `member_not_linked` | The person's Slack account isn't linked to OpenWork. |
| `slack_error` | Slack refused the message. |
| `email_unavailable` | No address, or sending failed. |
| `interrupt_budget` | The person already had 30 interrupts today. |

**One desktop, not all of them.** A desktop delivery is claimed by the first signed-in desktop that sees it (`POST /v1/notifications/:id/desktop-claim`); the others stay quiet. The desktop shows a native banner when it is in the background and follows the person's desktop notification setting. In front, it shows a toast. Either way the message is added to the app's notification list.

**Limits.** Each sender can make 5 sends to members or everyone per minute and 50 per day. Each recipient still has their own limits: 10 notifications a minute and 200 a day, of which 30 can interrupt. The same message or `key` is delivered to each person only once per day. One person being over their limit or already having the message doesn't stop it from going to the others. One send reaches at most 500 people; in a larger organization, `everyone` is refused and you name the people instead. If one person's notification fails, the others still go out and that person is reported as failed. With a session sign-in (not an API key), sending to other people asks for a recent sign-in.

**Who can be notified.** `notifyMe` and `openwork notify me` notify only the signed-in person, or the person the Automation or agent runs for. `notifyMembers` can notify up to 100 current members by email address or member ID, or everyone in the organization, including the sender. If any named entry doesn't match a current member, nothing is sent. Other people see a `From <sender name>` line at the end of the message (`From an organization admin` when the sender has no name).

**Permission.** Sending to members or everyone requires **Notify members**. Owners and super admins have it by default, and it can be given to a role in permission settings.

**Agents.** `notifyMe` changes something, so it follows the agent's Allow, Ask and Block rules and asks first by default. An agent should use `notifyMembers` only when the person explicitly asks to notify someone else or everyone, never to report routine progress.

## How to try it

1. On self-hosted deployments, turn on `notify` for the organization in `/admin` › Features.
2. From a terminal: `openwork notify me "Nightly export finished" --urgent`. With the desktop app open in the background, a banner appears.
3. `openwork notify me "Deploy finished" --via slack,email`, then `openwork notify list` to see where it went.
4. In a chat: "notify me on Slack when you're done". The model calls `notifyMe` with `via: ["slack"]`.
5. With **Notify members**, run `openwork notify member sam@example.com,kim@example.com "The report is ready"` using the email addresses of two current members. They see the message in their OpenWork notification list with a `From <sender name>` line.
6. Run `openwork notify everyone "Scheduled maintenance starts at 6 pm" --dry-run` to preview without sending. When you're ready to send it to every member, including yourself, leave off `--dry-run` and confirm. Use `--force` only to skip the confirmation.

## Turning it off

Sending and listing answer `404 feature_disabled`, the notification tools are no longer offered, and the desktop stops checking. Stored notifications are kept and show again if it is turned back on.

## What to watch

- `notification.send` audit events and their `external` delivery. Sends to members or everyone use `notification.send_to_members`; the audit event does not include the message text.
- A 429 `rate_limited` answer for a send to members or everyone means the sender hit their limit and nothing went out. In a successful response, check how many people were skipped because of their own limits or because they already had the message that day.
- A 404 `member_not_found` answer lists the entries that did not match current members. Nothing was sent.
- Deliveries skipped with `slack_app_not_installed` or `member_not_linked`: people who would need the Slack app or a linked account.

## Not built yet

An inbox page of its own, per-source mute, quiet hours, email only when a banner stays unread, phone push, and notifications Den raises itself, such as when an agent asks for a decision.
