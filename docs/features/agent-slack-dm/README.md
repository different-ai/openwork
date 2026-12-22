# Agents message their owner in Slack

Available on OpenWork Cloud. Owner: `benjaminshafii`. It needs `personalAgents`, and the person the agent runs for needs their Slack account linked to OpenWork in Slack.

**Send you a Slack message** (`slack_send_as_bot`) appears on the agent's **OpenWork** connector. It follows the same **Allow**, **Ask** and **Block** rules as other agent tools. Posting to a channel also requires permission for that workspace and channel.

## What changes

| Tool | Read-only | Default | Meaning |
|---|---|---|---|
| `slack_send_as_bot` | no | Ask | DM the person the run is for, from the OpenWork app. |

- **Owner DMs by default.** An agent can message the person it runs for. It cannot DM another person. Channel posts require separate permission.
- **Same limits as members.** The usual send rules still apply: rate limits, the duplicate check, and validation for Slack components.
- **Ask, Allow or Block.** On **Ask**, the send creates a pending request card for the owner and nothing is sent. On **Allow**, it sends. On **Block**, the tool is hidden from the run. Organization agent rules can still block it.
- **Routine runs and standing chats.** Both `/mcp/agent` and `/mcp/agent-chat` offer it when personal agents are enabled.

## How to try it

1. Turn on `personalAgents` for the organization in `/admin` › Features.
2. Link your Slack account to OpenWork in Slack.
3. On an agent, turn on the **OpenWork** connector and set **Send you a Slack message** to **Allow**.
4. Give a routine an instruction such as "DM me the result", then run it. The DM arrives from the OpenWork app.

## Approve one posting destination

Invite @openwork to the destination. Check that the member can read it. In the Slack web URL `app.slack.com/client/T0123ABCD/C0123ABCD`, the first ID identifies the workspace and the second identifies the channel. Use the IDs from your own channel.

```sh
openwork agents slack posting "Weekly report" allow --team T0123ABCD --channel C0123ABCD
openwork agents connectors tools "Weekly report" OpenWork
openwork agents slack posting "Weekly report" block --team T0123ABCD --channel C0123ABCD
```

Choose **allow** for unattended posting, **ask** for approval or **block** to revoke. Check both the Slack messaging permission and the destination rule under OpenWork before scheduling. A routine with approval pending cannot post unattended. Organization restrictions still apply. A channel rule does not change which agent answers mentions. Only C-prefixed IDs are supported because some group DMs use G-prefixed IDs.

In the routine, specify the OpenWork bot and the channel ID. A successful post returns a channel ID and message timestamp. A fallback DM reaches the owner only. If Slack reports missing membership, invite the app before trying again. If the result is uncertain, check the channel before retrying.

## What to watch

- `slack_send_as_bot` refusals on agent runs (`policy_blocked`, `needs_approval`) in run receipts and in `den_agents_health`.
- Slack delivery failures (`slack_error`, `rate_limited`, `daily_limit_reached`) from agent runs. These are the same codes members see.
