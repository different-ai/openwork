# Agents in Slack channels

`agentSlackChannels` is off by default. Owner: `benjaminshafii`. It needs `personalAgents` and a connected Slack workspace.

This is the first slice. It decides **which agent a channel belongs to** and **who is let through**. It does not run the agent yet: see "Not built".

## What it does

Someone who manages an agent picks a Slack channel for it. From then on, when a person mentions OpenWork in that channel:

1. The mention belongs to the agent. The speaker's own assistant does not run there.
2. OpenWork works out who is speaking, using the same Slack account link the Slack assistant already uses.
3. The speaker is let through only if they can use the agent under its existing sharing: the owner, a person it is shared with (manager or collaborator), or someone covered by its audience (the whole organization, or a team they are in). This is the same check every other agent route uses.
4. Everyone else gets one private line, visible only to them: "You don't have access to this agent." Nothing else happens: no model call, no tool call, no spend.
5. A speaker who is let through gets one private line saying agents can't answer in Slack channels yet, and the agent's activity log records that the mention happened (channel id and member, never the message).

With the flag off, or in a channel no agent has, every mention is handled exactly as before.

## Security model

- **The agent's own access only.** A speaker's permission decides whether the mention is accepted. It never lends the speaker's connections, files or identity to the agent. Because no turn runs yet, nothing is called on anyone's behalf.
- **A channel belongs to the organization's own Slack workspace.** The workspace id is copied from the organization's Slack install when the channel is added. A mention is matched on organization, workspace and channel together, so one organization can neither add nor receive another organization's channel.
- **Unknown speakers get nothing.** A Slack user who is not linked to an active member of the agent's organization, a guest, a removed member and a member of another organization are all refused with the same line.
- **The refusal does not leak.** It names no agent, gives no reason and says nothing about who has access. It is sent privately to the speaker.
- **A paused or archived agent does not answer.** People with access get "This agent isn't answering right now."
- **Bots are ignored and retries are handled once**, by the Slack assistant's existing checks. This feature adds none of its own.
- **No new Slack permissions.** Channels are given by id (`C0123ABCD`). Channel names are not looked up, people are not imported from Slack, and the Slack directory is not read.
- **No routing is left behind.** Archiving the agent removes its channels. Disconnecting the Slack workspace removes every agent channel in it.

Who may add or remove a channel: the caller must be the agent's owner or a manager of it, **and** hold the Manage connections permission (`connections.manage`), **and** have signed in recently. An admin who does not manage the agent cannot add a channel to it; they can stop it by pausing or archiving the agent, or by disconnecting Slack.

## Turn it on

Turn on `agentSlackChannels` for the organization (`personalAgents` must be on too). Connect Slack to the organization and turn on the Slack assistant for the connection.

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

A channel has one agent at most (409 if it already has one). An agent can have several channels. Adding a channel answers 409 when the organization has no Slack workspace connected, or has more than one.

If the Slack connection limits the assistant to a list of channels, a channel outside that list is still ignored, as today.

## Not built

- **The agent's answer.** No agent turn runs from a channel. An agent turn today always runs under a human member's credential, so it would act with that person's connections and approvals. Running it under the speaker breaks "the agent's own access only"; running it under the owner would hand every speaker the owner's authority. It needs an agent credential of its own first.
- **One conversation per Slack thread.** The agent's chat is one conversation per person today.
- **Approvals from a channel.** Tools that need approval cannot be approved from Slack, and an approval given in the owner's private chat must not be usable from a channel.
- **Budgets.** Chat turns are not counted against an agent's budget today, so there is nothing to check a channel turn against.
- **Thread context and replies without a mention.** OpenWork is only told about mentions and has no permission to read channel history. Reading a thread, or answering a reply that does not mention OpenWork, needs the `channels:history` permission and the `message.channels` event.
- **Picking a channel by name**, which needs `channels:read`.
- **A Den page.** This ships as the API and the CLI.

It has only been run against a stubbed Slack and a stubbed model. It has not been tried in a real Slack workspace.
