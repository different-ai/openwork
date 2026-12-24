# Artifacts from the command line

`artifactsCli` is included on Cloud and opt-in on self-hosted deployments. Owner: `benjaminshafii`.

With it, a member publishes an artifact from a React source file in the terminal, or replaces the source of an artifact they can edit. It adds two API routes. They call the same functions, with the same permission checks, as the `create_app` and `update_app` tools an agent uses in chat.

The rest of `openwork artifacts` (`list`, `show`, `call`, `grant`, `revoke`) uses routes that already existed and is not behind this flag.

## What it does

```sh
openwork artifacts deploy ./tracker.tsx --name "Request tracker"
openwork artifacts list
openwork artifacts show "Request tracker"
openwork artifacts grant "Request tracker" --teams Support
openwork artifacts revoke "Request tracker" --teams Support
openwork artifacts call "Request tracker" --input ./input.json
```

New routes, behind the flag:

| Route | What it does | Needs |
|---|---|---|
| `POST /v1/mcp-apps` | Compiles the source and publishes it as a new artifact in a new private Plugin named after its title. Body: `title`, `textFallback`, `reactSource`, optional `description` and `cssSource`. | Organization member who may create a Plugin |
| `PUT /v1/mcp-apps/:appId` | Compiles the source and publishes it as the next revision. Same body plus `expectedRevisionId`. The artifact keeps its tools, storage and public link. | Editor of the artifact |

Both answer 404 `feature_disabled` while the feature is off, and 404 where artifacts are turned off on the deployment.

Existing routes the other commands use, unchanged:

| Command | Route | Needs |
|---|---|---|
| `list`, `show` | `GET /v1/mcp-apps` | Organization member. Returns the artifacts the caller can open. |
| `list`, `show` (shared with) | `GET /v1/plugins/:pluginId/access` | Manager of the Plugin. Without it the CLI says only managers can see this. |
| `grant` | `POST /v1/plugins/:pluginId/access` with role `viewer` | Manager of the Plugin. The whole organization also needs `sharing.share_org_wide`. |
| `revoke` | `DELETE /v1/plugins/:pluginId/access/:grantId` | Manager of the Plugin |
| `show`, `call` | `GET /v1/workflows` | Organization member. Returns the Workflows the caller can use. |
| `call` | `POST /v1/workflows/:configObjectId/run` | Access to the Workflow. It runs with the caller's own connector access. |

### What a deployed artifact cannot have

The body is strict. A request that carries `tools`, `storage`, `public`, `site`, `publicName` or `pluginId` is refused with 400 and nothing is stored.

- **Tools.** Binding a connector tool to an artifact is decided in chat, where the person sees and approves it. The routes refuse any tool.
- **Storage.** The storage that exists is typed collections, declared when an artifact is built in chat in OpenWork Cloud. There is no SQLite and no other database. `openwork artifacts deploy --storage <kind>` answers `not_supported` and says this.
- **A public link.** Use the existing public sharing setting.
- **A server.** An artifact is a React view in a sandboxed frame. It cannot listen on a port, run timers on a server, or fetch from the network. Neither the CLI nor these routes look for such code in the file. The compiler and the frame's content policy decide.

### Replacing

`deploy --name <name>` replaces the artifact when one with that name is in the caller's list, and creates one otherwise. The CLI reads the current revision from the list and sends it as `expectedRevisionId`. If the artifact changed in between, the route answers 409 `mcp_app_revision_conflict` and nothing is stored.

A name that belongs to an artifact the caller cannot see is treated as new. The route then answers 409 `duplicate_plugin`, because the Plugin name is taken.

### Sharing is on the Plugin

`grant` and `revoke` change access to the artifact's Plugin, so they cover everything in it. An artifact deployed from the CLI has a Plugin to itself. A person given the Plugin as viewer or editor can open the artifact. They cannot replace its source: that needs editor access to the artifact itself, which no command gives.

### `call` runs a Workflow

An artifact is a view and has nothing to call. `call` runs a Workflow from the same Plugin, once, as the caller. With several Workflows it needs `--workflow`. With none it says so. A Workflow that sits in several Plugins is listed under one of them, so it may not be found from the artifact's Plugin.

## Who can use it

- Deploying a new artifact needs what creating a Plugin needs. Replacing needs editor access to the artifact.
- A member the Plugin is not shared with gets 403. Another organization gets 404.
- Both routes are recorded in the audit log as `mcp_app.deploy` and `mcp_app.redeploy`.

## Turn it on

On self-hosted deployments, turn on `artifactsCli` for the organization in the feature settings.

While the feature is off, the two routes answer 404 `feature_disabled`, nothing is stored, and every other route behaves as before.

## Not built

- **Tools, storage and public links from a file.** See above.
- **Letting a teammate replace an artifact.** There is no way to give someone editor access to one artifact from the CLI.
- **A description or fallback text of its own.** `deploy` sends the name as the text shown where the artifact cannot be drawn, also when it replaces an artifact built in chat, so that artifact's own fallback text is overwritten. A new artifact has no description; a replaced one keeps its description.
- **Deleting an artifact, or reading its source back.**
- **The older generated artifact views** under `/v1/apps`. These commands do not list them.
- **API key scopes.** The chat tools need the `mcp:write` scope. These routes accept any credential that acts as an organization member, like the other organization routes.

## How it was verified

- `ee/apps/den-api/test/api/artifacts-cli.api.test.ts` covers the flag being off (both routes answer 404 and nothing is stored), bodies with tools, storage, a public link or a Plugin id, source that does not compile, a new artifact in a new private Plugin, a taken name, a member without the Plugin and another organization, a stale revision, a replacement, and a member with viewer or editor access to the Plugin being able to list the artifact but not replace it.
- `packages/cli/test/artifacts.test.ts` covers each command against a stand-in API, including `--dry-run`, confirmations and refusals.
- The commands were not run against a real Den. `call`, `grant` and `revoke` were verified only against the stand-in API, and by reading the routes they use.
