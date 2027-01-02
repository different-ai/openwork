# Approvals

Each board is a separate shared workspace. The owner can add a design request, record a private cost, then invite an assigned member as a reviewer or viewer. Both collections use the parent path `["teams", "design"]`. Only the requests collection is shared. A reviewer may read and update its rows. A viewer can only read them.

Build from the repository root with the checked-in CLI.

```sh
out="$(mktemp -d)"
pnpm exec tsc --noEmit -p examples/modules/approvals
node packages/cli/bin/openwork.mjs extensions build examples/modules/approvals --out "$out/approvals.json"
```

Use trusted code in a disposable organization with installed extensions enabled. Assign this release to both test members. Create two boards and invite the reviewer to only one. Check the private cost and unshared board are absent for the reviewer. Approve and decline the same pending request in two browsers. One revision can win. Check both people see the same saved outcome. Disconnect a browser, add a request, reconnect, then revoke the reviewer.

The [client](./client.tsx) uses `useWorkspace`, `useCollection`, the host button and layout protection. There is no connection setup in the extension. The ordinary update permission permits replacing the row. A regulated approval process with immutable evidence or a restricted decision transition would also need a server-side workflow.

See the [collaboration guide](../../../packages/docs/extensions/realtime.mdx) and [local runtime tests](../../../ee/apps/den-api/realtime/README.md).
