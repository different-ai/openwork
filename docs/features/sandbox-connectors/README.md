# Connectors with Force OpenWork Sandbox

`sandboxConnectors` · off by default on cloud and self-hosted deployments · owner: [reachjalil](https://github.com/reachjalil)

Force OpenWork Sandbox used to remove every skill and connector. With this rollout on, commands and files still run only
in the sandbox, and a person can keep skills and the connectors they pick.

Settings → Permissions lists the person's connectors under **Force OpenWork Sandbox**. Each starts off.

## What stays available

| Surface | With Force on |
| --- | --- |
| Commands and files | In the sandbox only, as before |
| Skills | Available. The organization's skill permission still applies |
| A connector the person turned on | Available. Its tools are offered directly, not through `execute` |
| A connector that runs on this computer | Off, and not listed. This covers local commands and addresses that point at this computer |
| `execute`, computer use, the built-in browser, file transfer, project plugins | Off, as before |

- A choice covers one name and one address. If the address changes, the connector is off until the person turns it on
  again.
- Choices are checked before OpenWork connects a server and before every tool call. Turning a connector off stops its next
  call, including in a running task.
- The organization's MCP server permission and the chat's own tool approvals still apply.
- When the organization requires Force, connectors stay off and Settings says so.
- If OpenWork can't check the organization's policy, or the rollout is off, nothing extra is kept.

Connectors run outside the sandbox, on their own servers. A connector can change data in the app it connects to, so this
mode protects the computer, not the connected apps.

## Limits

- A skill's instructions load, but the files stored next to it are not in the sandbox. A skill that runs its own script
  needs that folder added to Authorized folders.
- Connectors that OpenWork signs in to through its own local address are not listed yet.
- Signing in to a connector again and opening its interactive views need Force off.

## Local API

- `GET /workspace/:id/sandbox-connectors` returns `{ access, connectors: { name, url, allowed }[] }`. `access` is `allowed`,
  `organization` (Force is required) or `off`.
- `PUT` with `{ name, url, allowed }` saves one choice and returns the same shape. It needs collaborator access, uses the
  existing approval and is audited.

Choices live in `runtime_sandbox_connectors`, apart from the sandbox settings, so an older app keeps reading those.

## Check it

1. Turn the flag on for a test member. Add one remote connector and one local MCP server. Turn Force on.
2. In Settings → Permissions, check that only the remote connector is listed. Turn it on.
3. Ask the agent to run `uname -s`, then to use the connector. Expect `Linux`, then a connector result.
4. Turn the connector off and ask again. Expect the agent to have no such tool.

Automated: `apps/server/test/sandbox-connectors.vitest.test.ts`. Against the packaged engine, with
`OPENWORK_TEST_SANDBOX_NATIVE=1`: `apps/server/test/sandbox-connectors-native.vitest.test.ts`.

Turn the flag off to return to the sandbox tools only. Desktops apply it within a minute, on the next message.
