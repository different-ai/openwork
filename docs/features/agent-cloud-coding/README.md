# Agent cloud coding

`agentCloudCoding` is off by default and exists on cloud deployments only. Owner: `benjaminshafii`. It needs `personalAgents` and `cloudCoding`, plus **Computer** turned on for the agent so it has a Linux computer to run the setup script on.

Without it, `cloud-coding:start` is refused on every personal-agent turn (`policy_blocked`), so an agent cannot clone an organization repository or prepare a branch for review even when `Computer` is turned on. With it, **Cloud coding** (`github-cloud-coding`) appears as a built-in connector in the agent's tool catalog alongside **Computer** and **OpenWork**, governed by the same `Allow`, `Ask` and `Block` rules.

## What changes

| Tool | Read-only | Default when Cloud coding is on | Meaning |
|---|---|---|---|
| `cloud-coding:repositories` | yes | Allow | List repositories the organization allows for Cloud coding. |
| `cloud-coding:status` | yes | Allow | Check a Cloud coding task's push approval or pull request link. |
| `cloud-coding:start` | no | Ask | Mint a short-lived task setup command for one repository on the agent's computer. |

- **Human push gate stays mandatory.** Allowing `cloud-coding:start` on an agent only lets it clone the repository on its Linux computer, run checks and submit a push approval request. The sandbox still holds no GitHub write token, and every push waits for the acting member's explicit `allow_once` decision through the Cloud coding gateway.
- **Scheduled routines and standing chats.** Both `/mcp/agent` (routine runs) and `/mcp/agent-chat` (standing agent chats) expose the Cloud coding tools when `cloudCoding` and `agentCloudCoding` are enabled for the organization and caller.
- **Ask-first connector requests.** When Cloud coding is off on an agent, `search_capabilities` lists it in `offConnectors` / `offTools` so the agent can ask for access with `request_agent_connector_access`.

## How to try it

1. Enable `personalAgents`, `cloudCoding` and `agentCloudCoding` for the test organization in `/admin` › Features, and connect GitHub + link your GitHub account under Cloud coding.
2. On a personal agent, turn on **Computer** and **Cloud coding**, and set `cloud-coding:start` to **Allow** if an unattended routine should prepare fixes on a schedule.
3. Run the agent (in chat or via a routine): it starts a Cloud coding task on its Linux computer, runs tests, and creates a pending push approval without pushing unapproved commits.

## Turning it off

Flipping `agentCloudCoding` off (or hitting the kill switch) immediately hides the **Cloud coding** connector from personal-agent tool catalogs and causes `cloud-coding:start` on agent turns to return `policy_blocked` again. Existing tasks, approvals, pull requests and stored tool rules remain intact.

## What to watch

- Audit events: `cloud_coding.task.start`, `cloud_coding.push.requested`, `cloud_coding.push.approved`, `cloud_coding.pull_request.opened`.
- Admin MCP: `den_review_inbox` (pending push approvals and failing routines) and `den_agents_health` (routine run status, runtime and spend).
