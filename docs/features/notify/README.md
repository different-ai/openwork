# Notify you (`notify`)

`notify` is off by default and exists on cloud and self-hosted deployments. Owner: `benjaminshafii`.

A chat, an Automation, an agent or the `openwork` command can send the person it runs for a short message. Den stores it, applies limits and duplicate checks, and delivers it: a native banner from the desktop app on macOS, Windows or Linux, a Slack DM from the OpenWork app, or an email.

Before this, the only way to be told about something from an Automation was a Slack DM from the OpenWork Slack app. That needed the app installed in the workspace and did nothing for people without it.

## How it works

```
chat / Automation / agent ─ MCP notifyMe ─┐
openwork notify me "…" ─ POST /v1/notifications ─┴▶ Den: limits, duplicates, store
                                                       │
                     ┌─────────────────────────────────┼──────────────────────────┐
                     ▼                                 ▼                          ▼
        desktop: queued, first desktop     Slack DM from the OpenWork app     email
        to claim it shows the banner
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

**What the sender is told.** Each delivery reports `sent`, `queued` (the desktop shows it when it next checks) or `skipped`, with a reason:

| Reason | Meaning |
|---|---|
| `desktop_offline` | No desktop is online; it shows when the app opens, within a day. |
| `slack_app_not_installed` | The OpenWork Slack app isn't installed in the workspace. |
| `member_not_linked` | The person's Slack account isn't linked to OpenWork. |
| `slack_error` | Slack refused the message. |
| `email_unavailable` | No address, or sending failed. |
| `interrupt_budget` | The person already had 30 interrupts today. |

**One desktop, not all of them.** A desktop delivery is claimed by the first signed-in desktop that sees it (`POST /v1/notifications/:id/desktop-claim`); the others stay quiet. The desktop shows a native banner when it is in the background and follows the person's desktop notification setting. In front, it shows a toast. Either way the message is added to the app's notification list.

**Limits.** Each person can get 10 notifications a minute and 200 a day, of which 30 can interrupt. The same message, or the same `key`, is delivered once per day; a repeat answers `duplicate` and nothing is sent.

**Who can be notified.** Only the caller: the person signed in, or the person an Automation or agent runs for. There is no way to name someone else.

**Agents.** `notifyMe` is an OpenWork tool that changes something, so on an agent it follows the agent's Allow, Ask and Block rules and asks first by default.

## How to try it

1. Turn on `notify` for the organization in `/admin` › Features.
2. From a terminal: `openwork notify me "Nightly export finished" --urgent`. With the desktop app open in the background, a banner appears.
3. `openwork notify me "Deploy finished" --via slack,email`, then `openwork notify list` to see where it went.
4. In a chat: "notify me on Slack when you're done". The model calls `notifyMe` with `via: ["slack"]`.

## Turning it off

Sending and listing answer `404 feature_disabled`, the MCP tool is no longer offered, and the desktop stops checking. Stored notifications are kept and show again if it is turned back on.

## What to watch

- `notification.send` audit events and their `external` delivery.
- 429 `rate_limited` answers from a loop.
- Deliveries skipped with `slack_app_not_installed` or `member_not_linked`: people who would need the Slack app or a linked account.

## Not built yet

An inbox page of its own, per-source mute, quiet hours, email only when a banner stays unread, phone push, and notifications Den raises itself, such as when an agent asks for a decision.
