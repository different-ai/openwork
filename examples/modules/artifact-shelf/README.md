# Artifact shelf

A note shelf and a guest reader built with the [operation host](../../../packages/module-host/README.md) and a reviewed [Library entry](openwork.json). The example owns the definition, storage, queries, agent action, sharing rules and both UIs. It uses no built-in Artifacts data. Removing the Library entry leaves the original OpenWork views intact.

Run from the root with Node 24.24 and the host dependencies installed.

```sh
node examples/modules/artifact-shelf/start.mjs
```

Open the three private links in separate tabs. Replace `--port 0` with a fixed unprivileged port for a stable operator binding. The command prints the `OPENWORK_MODULE_VIEWS` entry for the local server. To add the shortcut in a development workspace, run `openwork dev ./examples/modules/artifact-shelf --preview --once` and review it. A fresh tab asks for the owner key from the private owner link. Sign in only at the trusted local origin.

1. The **owner** sees the assistant's sample site visit note. Choose **Share for one hour** with `visitor@example.invalid`. Copy the item ID.
2. Open the item in **visitor**. The same ID fails in **other**. The ID identifies a note. The server also checks the guest address, sharing period and service grant.
3. Keep the visitor page open and choose **Stop sharing** as owner. The next read removes the content. Saving a new revision also ends sharing. Existing copies cannot be recalled.
4. Use **New note** for another example. Search your titles or restart the local service with the same data directory. A restart generates fresh links. Previously issued shelf credentials are valid until their expiration.

Use the included host. The reader requires uncached provider operations so that retries after revocation must confirm access again. Startup fails on older hosts without that option.

The owner service persists private data at `examples/modules/artifact-shelf/.data` by default. Pass `--data` with a fresh directory for an isolated session. The reader runs on another local port with its own in-memory accounts. It has a single read operation. Its relay can read a shared revision for an address that the portal verifies. The reader rechecks identity before returning content. Never expose a relay key to a client.

These demo links expire in eight hours. The identity callback supplies two simulated, preverified addresses. The app sends no email. A deployment must authenticate the guest, validate email ownership and trust the portal that performs this check. Both listeners are loopback-only. Use test data. Shut down both with Control-C.

## Agent and tests

Start with `--agent` to print a key restricted to `shelf.create@1`. In a separate Bash terminal, set `OPENWORK_MODULE_ORIGIN` to the owner service origin. The agent can add a note for the member. It cannot read, search or share it. Use one request ID per intended note. Refresh the owner's tab to see the result.

```sh
read -rs OPENWORK_MODULE_CREDENTIAL
export OPENWORK_MODULE_CREDENTIAL
printf '%s' '{"title":"Field report","body":"Walk the entrance again at noon."}' | node packages/module-host/cli.mjs call shelf.create@1 visit-one
unset OPENWORK_MODULE_CREDENTIAL
```

The tests reuse the browser driver from the [Workbench](../workbench/README.md). Install its test dependencies first.

```sh
node --test examples/modules/artifact-shelf/shelf.test.mjs
```
