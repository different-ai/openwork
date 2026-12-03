# Agents message their owner in Slack

`agentSlackDm` is off by default and exists on cloud deployments only. Owner: `benjaminshafii`. It needs `personalAgents`, and the person the agent runs for needs their Slack account linked to OpenWork in Slack.

Without it, an agent cannot send any Slack message. `slack_send_as_bot` is refused on every personal-agent turn (`policy_blocked`, "This tool cannot ask first yet…"), so a routine that finishes its work, or stages something that waits for a person, has no way to tell anyone. The result sits in the run receipt until someone looks.

With it, **Send you a Slack message** (`slack_send_as_bot`) appears on the agent's **OpenWork** connector. It follows the same **Allow**, **Ask** and **Block** rules as every other agent tool.

## What changes

| Tool | Read-only | Default | Meaning |
|---|---|---|---|
| `slack_send_as_bot` | no | Ask | DM the person the run is for, from the OpenWork app. |

- **Only the person it runs for.** An agent may only use `target: "me"`. That is the owner on a routine run, or the person chatting with it. Posting in a channel is refused with "an agent can only send a Slack DM to the person it runs for". Agents can't DM anyone else.
- **Same limits as members.** The usual send rules still apply: rate limits, the duplicate check, and Slack components when `slackRichMessages` is on.
- **Ask, Allow or Block.** On **Ask**, the send creates a pending request card for the owner and nothing is sent. On **Allow**, it sends. On **Block**, the tool is hidden from the run. Organization agent rules can still block it.
- **Routine runs and standing chats.** Both `/mcp/agent` and `/mcp/agent-chat` offer it when the flag is on.

## How to try it

1. Turn on `personalAgents` and `agentSlackDm` for the organization in `/admin` › Features.
2. Link your Slack account to OpenWork in Slack.
3. On an agent, turn on the **OpenWork** connector and set **Send you a Slack message** to **Allow**.
4. Give a routine an instruction such as "DM me the result", then run it. The DM arrives from the OpenWork app.

## Turning it off

Turning `agentSlackDm` off, or using the kill switch, removes the tool from agent tool catalogs and from agent discovery right away. Agent sends return `policy_blocked` again. Members' own Slack messages are unaffected, and stored tool rules are kept for when it is turned back on.

## What to watch

- `slack_send_as_bot` refusals on agent runs (`policy_blocked`, `needs_approval`) in run receipts and in `den_agents_health`.
- Slack delivery failures (`slack_error`, `rate_limited`, `daily_limit_reached`) from agent runs. These are the same codes members see.
