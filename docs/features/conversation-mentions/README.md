# Conversation mentions with @

- Feature key: `conversationMentions`
- Deployments: Included on Cloud, opt-in on self-hosted deployments
- Owner: `benjaminshafii`

## What changes

When enabled for an organization or member:

1. **Workbot**: Typing `@` in the Workbot composer opens a picker of your conversations across all enabled devices (backed by `GET /v1/workbot/sessions` → `listMemberRemoteSessions`). Selecting a conversation inserts `@Title` and attaches a removable conversation reference pill. When sent, Workbot receives a bounded `[OpenWork conversation references v1]` data envelope and reads the conversation via `remote-session:read` (calling `remote-session:attach` first for locally started `attachable` sessions when both organization and device settings allow `"all"`).
2. **Personal Agents (standing chat)**: Typing `@` in an agent's standing chat composer in OpenWork Desktop opens the same enabled-device conversation picker (backed by `GET /v1/sessions`). The agent's `/mcp/agent-chat` session gains read-only access to `remote-session:read`, `remote-session:status`, `remote-session:attach`, `remote-session:list`, and `remote-session:targets`, governed by the agent's existing **OpenWork** tool permission policy (and org/team/member tool rules) in addition to the existing device remote-session access policy.

## Permissions (existing sets only)

No new permission model is introduced:

- **Device & org remote-session access**: strictly owner-scoped (a member only sees and reads their own devices and sessions), enforced by `ee/apps/den-api/src/remote-sessions/access.ts`. Computers set to `off`, unchosen under `remoteTasksOptIn`, disconnected, or above the org ceiling are excluded from `@` suggestions and refused on read/attach. Locally started sessions appear only when both org ceiling and device owner choice are `all`.
- **Personal Agent tool permissions**: read-only remote-session capabilities live under the existing `OpenWork` built-in connector (`openwork`). If `OpenWork` is off or a tool is set to `ask`, the agent requests approval via the existing `request_agent_connector_access` flow; if blocked by agent, member, team, or organization rules, it is refused with `policy_blocked`. Mutating remote-session actions (`create`, `send`, `stop`, `answer`) remain blocked for personal agents.

## Kill switch behavior

Turning `conversationMentions` off:

- Hides the `@` conversation picker in Workbot and Personal Agent standing chat.
- Returns `404 feature_disabled` from `GET /v1/workbot/sessions` and strips `references` on in-flight sends.
- Removes `remoteSession` from `/mcp/agent-chat` and from personal agent execution.
- Already-sent messages with conversation references continue to render cleanly (the data envelope is always unwrapped on read).

## How to try it

1. On self-hosted deployments, turn on **Conversation mentions with @** (`conversationMentions`) for your organization or member in `/admin`.
2. Ensure at least one OpenWork Desktop device is signed in and allowed in **Settings > Devices** (and organization ceiling on **Manage > Computers** is `created` or `all`).
3. In Workbot or a Personal Agent standing chat, type `@` to search and pick a conversation from any enabled device, then ask a question about it.
