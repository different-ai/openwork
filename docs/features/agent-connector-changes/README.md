# Agent connector changes

`agentConnectorChanges` is off by default and exists on cloud deployments only. Owner: `benjaminshafii`. It needs `personalAgents`.

Without it, the only way to change which connectors an agent uses is to send the agent's whole tool settings again. With it, one connector can be added or removed in one call, and everything else the agent is allowed to do stays as it was.

## What it does

| Call | Body | Meaning |
|---|---|---|
| `POST /v1/personal-agents/:id/connectors` | `{ "connectionId": "…" }` or `{ "name": "…" }` | Let the agent use this connector. |
| `DELETE /v1/personal-agents/:id/connectors/:connectionId` | none | Stop the agent from using this connector. |

A name is matched without regard to case or extra spaces and has to match exactly one connector the caller can use.

Both answer the same way:

| Answer | Meaning |
|---|---|
| `200 { changed: true, connectionId, name, enabled }` | The owner made the change. It applies from the agent's next run. |
| `200 { changed: false, … }` | The agent already had the connector, or already did not. Nothing was written. |
| `202 { request }` | A manager asked. The change waits for the owner's yes, like any other change a manager makes to the tools. |

From the terminal:

```sh
openwork agents connectors list "Weekly digest"
openwork agents connectors add "Weekly digest" "Acme Tracker"
openwork agents connectors remove "Weekly digest" "Acme Tracker"
```

`list` reads `GET /v1/personal-agents/:id/tools` and works without this flag.

## Rules

- Only the owner or a manager can call these. A collaborator gets 403. An agent the caller cannot see, or one in another organization, answers 404.
- Adding needs all of these, checked in the caller's organization only:
  - the caller can use the connector (404 `personal_agent_connector_not_found` otherwise, the same answer as a connector that does not exist);
  - the agent's owner can use it too (409 `personal_agent_connector_owner_unavailable`);
  - the owner has connected it (409 `personal_agent_connector_not_ready`);
  - the organization does not block it for agents (403 `personal_agent_connector_blocked`);
  - the agent was not set up to never use it (403 `personal_agent_connector_never`).
- A name that matches more than one connector answers 409 `personal_agent_connector_ambiguous`. Use the id.
- Adding lets the agent use every tool of the connector under its usual rules: a tool that changes something still asks first, and tools the agent or the organization blocked stay blocked.
- Removing turns the connector off for the agent. Rules the agent had for single tools of that connector are kept, so they apply again if the connector is added back.
- Two changes made at the same moment both land: each call changes one connector's rule under a lock on the agent, and never rewrites the others.
- Each change is recorded in the agent's activity as a tools change, with the connector's name and whether it was added or removed. No credential, tool argument or tool result is stored.
- Only connectors added to the organization can be changed this way. Built-in connectors such as Google Workspace cannot be limited per agent yet.

## Not included

- A Den page or a desktop control. This ships as the API and the CLI commands.
- Changing single tools of a connector. Use the agent's tool settings for that.
- Taking back a one-time approval a person already gave for a tool on a removed connector. That approval still works once.
