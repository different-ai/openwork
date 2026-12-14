# Agents in Slack channels

An agent can answer mentions of OpenWork in a Slack channel linked to it. This needs `personalAgents` and a connected Slack workspace. `agentSlackChannels` is no longer a separate flag. Owner: `benjaminshafii`.

## What it does

Someone who manages an agent picks a Slack channel for it. From then on, when a person mentions OpenWork in that channel:

1. The mention belongs to the agent. The speaker's own assistant does not run there.
2. OpenWork works out who is speaking, using the same Slack account link the Slack assistant already uses.
3. The speaker must have access through the agent's sharing rules: as its owner, as a manager or collaborator, or as a member of its audience (the whole organization or a team they are in).
4. A speaker without access gets one private line: "You don't have access to this agent." A speaker with access also gets a private refusal if the agent is not answering or has reached its monthly budget. Refusals do not start an agent turn, call the model or use agent tools.
5. OpenWork starts one agent turn for an accepted mention. The agent answers under its display name. If Slack does not let OpenWork customize the sender name, OpenWork puts the name at the start of the reply. If the speaker adds `--private` or the Slack installation is in shadow mode, the reply goes to a DM.
6. OpenWork records the message as a chat turn for that agent and speaker. The activity log records the channel and speaker, not the message text.

If the runner reports a failure, OpenWork records the turn as failed with the runner's error code. The completion log includes the same code. The usual Slack failure line is "This task couldn't finish. Try again, or ask in a different way."

The Slack worker also marks a saved turn as failed with a code when it gives up, has no runner configured, ends the turn because it can no longer identify the speaker, stops the turn on request, or refuses to start it because of a usage limit or repeated service failures.

With `personalAgents` off, or in a channel with no linked agent, the Slack assistant handles mentions as usual.

## Security model

- **Tool access depends on the agent and the speaker.** The turn uses `/mcp/agent-chat`, the same tool endpoint as the agent's in-app chat, with a credential scoped to that turn. A connector tool must be allowed by the agent's rules, and the speaker must have access to the connector. For a connector that needs a personal login, OpenWork uses the agent's own login when it is ready and the agent's sponsor is still an active member with access to the connector. Otherwise, OpenWork uses the speaker's login if it is ready. Separately, the Slack assistant may use the speaker's linked Slack account to read the thread if the bot cannot.
- **Reply visibility.** Unless the reply goes to a DM, anyone in the channel can read it in the thread, even if they cannot use the agent.
- **Bindings are tied to the organization's Slack workspace.** OpenWork takes the workspace id from that organization's Slack installation. It matches each mention on organization, workspace and channel together.
- **Speakers must be linked to an active member.** A Slack user who is not linked to an active member of the agent's organization is refused. This includes links to removed members or members of another organization.
- **Access refusals are private.** Unknown speakers and speakers without access get the same line. It does not name the agent or say who has access.
- **A paused agent does not answer.** People with access get "This agent isn't answering right now." An archived agent no longer has channel bindings.
- **Bots are ignored and repeated deliveries are handled once.** The Slack assistant filters out bots and checks Slack event IDs. The agent also checks for an existing turn for the event.
- **Channel lookup uses the Slack installation.** You can give a channel id or a name. Looking up a name needs the Slack channel list permissions (`channels:read` and `groups:read`). Setting the reply's sender name needs `chat:write.customize`.
- **No routing is left behind.** Archiving the agent removes its channels. Disconnecting the Slack workspace removes every agent channel in it.

Who may add or remove a channel: the caller must be the agent's owner or a manager of it, **and** hold the Manage connections permission (`connections.manage`), **and** have signed in recently. An admin who does not manage the agent cannot add a channel to it; they can stop it by pausing or archiving the agent, or by disconnecting Slack.

## Turn it on

Turn on `personalAgents` for the organization. Connect Slack to the organization and turn on the Slack assistant for the connection.

## Try it

Invite OpenWork to the channel in Slack first (`/invite @openwork`), then:

```sh
openwork agents slack add "Northstar helper" --channel C0123ABCD
openwork agents slack list "Northstar helper"
openwork agents slack remove "Northstar helper" --channel C0123ABCD
```

Or over the API:

| Route | Who |
|---|---|
| `GET /v1/personal-agents/:id/slack-channels` | Owner or manager of the agent |
| `POST /v1/personal-agents/:id/slack-channels` with `{ "channelId": "C0123ABCD" }` | Owner or manager, Manage connections, recent sign-in |
| `DELETE /v1/personal-agents/:id/slack-channels/:channelId` | Owner or manager, Manage connections, recent sign-in |

A channel has one agent at most. Adding it to a different agent returns 409. An agent can have several channels. Adding a channel also returns 409 when the organization has no Slack workspace connected or has more than one.

If the Slack connection limits the assistant to a list of channels, a channel outside that list is still ignored, as today.

## Limits

- **Chat history.** The agent's chat record is one conversation per speaker, not one per Slack thread.
- **Approvals from a channel.** A tool that needs approval does not continue from Slack. The speaker can see the request in the agent's in-app chat.
- **Reactions and background tasks.** Channel turns use the agent-chat profile, which does not add emoji reactions or start background tasks.
- **Budgets.** The monthly check looks at the agent's routine spend. It does not count chat turns toward that budget.
- **Thread context and replies without a mention.** OpenWork tries to read the thread when mentioned, but it can answer without that context if Slack does not return it. A reply without a new mention does not start a turn.
- **A Den page.** Channel setup uses the API or CLI.

Answering in a channel is covered by automated tests and has not yet been confirmed in a real Slack workspace.
