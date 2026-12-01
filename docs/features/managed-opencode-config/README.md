# Managed OpenCode config

`managedOpencodeConfig` is off by default and exists on cloud and self-hosted deployments. Owner: `benjaminshafii`.

With it, an admin publishes an OpenCode config file for the organization from the terminal and assigns it to everyone, to teams or to single members. An assigned member's desktop app applies the file to its engine, and the admin can see for each member whether their desktop has done so.

A member is governed either by the file or by the engine rules of Agent permissions, never both. See [One or the other](#one-or-the-other).

**A published file can run code on members' computers and send their prompts elsewhere.** The file may hold any OpenCode key. Plugins and local MCP servers run on every assigned member's computer, and a provider entry can send prompts to the address it names. Only people who may manage agent permissions can publish or assign, and each of those changes needs a recent sign-in and is recorded in the audit log.

## What it does

```sh
openwork opencode-config publish secops ./opencode.json
openwork opencode-config assign secops --teams "SecOps Pilot"
openwork opencode-config status secops
openwork opencode-config list
openwork opencode-config show secops
openwork opencode-config unassign --teams "SecOps Pilot"
openwork opencode-config remove secops
```

| Route | What it does | Needs |
|---|---|---|
| `GET /v1/org/opencode-configs` | Lists the configs and who each is assigned to. File contents are not returned. | `agent_permissions.view` |
| `PUT /v1/org/opencode-configs/:name` | Checks and stores a file under a name, or replaces the one stored there. Body: `config`. | `agent_permissions.manage`, recent sign-in |
| `GET /v1/org/opencode-configs/:name` | One config with its contents and assignments. | `agent_permissions.view` |
| `DELETE /v1/org/opencode-configs/:name` | Deletes a config that is assigned to nobody. | `agent_permissions.manage`, recent sign-in |
| `POST /v1/org/opencode-config-assignments` | Assigns a config. Body: `config` and a `target` of `{ "everyone": true }`, `{ "teamId" }` or `{ "memberId" }`. | `agent_permissions.manage`, recent sign-in |
| `POST /v1/org/opencode-config-assignments/remove` | Removes the assignment of one target. | `agent_permissions.manage`, recent sign-in |
| `GET /v1/org/opencode-config-status` | For each member a config reaches: which one, through what, and what their desktop reported. `?config=` narrows it to one config. | `agent_permissions.view` |

Every route answers 404 `feature_disabled` while the feature is off.

### The file

The file is an OpenCode config in the current format: `permissions`, `policies`, `providers`, `plugins`, `mcp`, `agents`, `skills`, `commands`, `instructions` and any other key OpenCode reads. It must be plain JSON, without comments or trailing commas.

A file is refused, and nothing is stored, when:

- it is not one JSON object, is larger than 256 KiB, nests deeper than 32 levels or holds more than 20,000 values;
- it uses an OpenCode v1 key name: `permission`, `provider`, `plugin`, `agent` or `command`. The answer names the current key;
- it defines a provider whose id starts with `openwork` or `ipr_`, or an MCP server whose name starts with `openwork`. OpenWork uses those names for its own providers and connections;
- `permissions` is not a list of `{ action, resource, effect }` rules with an effect of `allow`, `ask` or `deny`;
- any key is named `__proto__`, `constructor` or `prototype`.

`$schema` is dropped. Publishing the same content again answers `unchanged` and keeps the version. Different content raises the version by one. An organization can hold 50 configs.

The answer to a publish says whether the file runs code (it has plugins or MCP servers) and whether it adds or changes model providers. The CLI prints both as warnings.

### Who gets which config

Everyone, each team and each member has at most one config assigned. Assigning another replaces it. When several reach a member, the member's own wins, then a team's, then everyone's. A member in several teams with a config gets the one from the team whose name sorts first.

### One or the other

For a member a config reaches, the file replaces these Agent permissions: **Commands**, **File edits**, **Folders outside the workspace**, **Web search** and **Skills on the computer**. OpenWork stops sending those rules to that member's desktop, so the file alone decides them.

These stay with Agent permissions for everyone, including members with a file, because OpenWork enforces them outside the engine config: opening websites in the built-in browser, uploads to websites, private values, computer use, file sends, sandbox and host execution, and the MCP server permissions. On the desktop they are written after the file's rules, so they win where both speak about the same action. A deny on local MCP servers in Agent permissions therefore still blocks MCP servers the file adds.

The Agent permissions page does not yet show which members have a file. Until it does, an admin has to know that changing the five replaced permissions has no effect for those members.

Members without a config are not affected in any way.

### On the desktop

The desktop app says it can apply a managed config when it asks Den for its settings. Den answers with the file and without the five replaced rule groups. The desktop writes the engine's config with the file's keys, plus:

- OpenWork's own providers, which win over a file entry with the same id;
- OpenWork's own plugins, loaded before the file's;
- the file's `permissions`, then the Agent permissions OpenWork keeps, then OpenWork's own rules;
- the file's `skills` folders added to OpenWork's.

A desktop app from before this feature does not say it can apply a config. It keeps getting Agent permissions in full, so it is never less restricted than before, and it shows as `waiting`. A managed member on the older engine cannot start work until the app is updated.

Removing the assignment, or turning the feature off, gives the member's desktop Agent permissions in full the next time it asks.

### Status

| State | Meaning |
|---|---|
| `waiting` | No desktop of this member has received a config. |
| `delivered` | A desktop received the current version and has not confirmed writing it. |
| `applied` | A desktop wrote the current version to its engine config. |
| `outdated` | The last version a desktop received is older than the current one. |

Status is kept per member, not per computer. With two desktops, it shows the one that asked last.

### Putting back local edits (`managedOpencodeConfigLock`)

This is a second flag, off by default, and it needs `managedOpencodeConfig`.

An admin can lock an assignment: `openwork opencode-config assign <name> ... --lock`, or `openwork policies publish <file> --team <team> --lock`. `--unlock` takes the lock off. Leaving both out keeps what the assignment had.

For a member a locked assignment reaches, the desktop app:

- stores a fingerprint of the engine config it wrote in `opencode.json.managed`, next to the file;
- compares the file with that fingerprint every 30 seconds, and whenever it writes the config;
- when the file differs or is gone, writes the managed version again and tells Den on its next settings request.

Den counts the report only when it names the version the member currently has and the assignment is locked. Status then shows, per member, how many times the file was put back and when it last happened.

What this is not:

- **Not a lock on the file.** The member can still edit it. The edit is noticed and undone, not prevented.
- **Not immediate.** An edit can be in effect for up to 30 seconds, and longer while the desktop app is closed.
- **Not proof against a determined member.** Someone who edits the fingerprint file as well, or stops the desktop app, is not detected.
- **Not a guarantee the running engine follows.** Whether the engine re-reads an edited or a restored file while it runs was not verified.
- **Not an exact count.** A report whose answer is lost on the way can be counted twice.

While `managedOpencodeConfigLock` is off, asking for a lock answers 404 `feature_disabled` and assigns nothing, lists and status show every assignment as not locked, desktops are not told about a lock, and reports are ignored. A lock stored earlier is kept and applies again when the flag is turned back on.

## Who can use it

- Publishing, assigning, unassigning and removing need the **Manage agent permissions** permission (`agent_permissions.manage`) and a recent sign-in.
- Listing, reading a config and reading status need **View agent permissions** (`agent_permissions.view`).
- Configs, teams and members are looked up inside the caller's organization only. A person who has not accepted their invitation cannot be assigned a config.
- Members cannot read the list or the status. A member's desktop receives only the config that reaches that member.

Removing a member, deleting a team or deleting the organization deletes the assignments and delivery records involved.

## Turn it on

Turn on `managedOpencodeConfig` for the organization in the feature settings.

While the feature is off, the seven routes answer 404 `feature_disabled`, no desktop receives a config, every desktop gets Agent permissions in full, and nothing is read from the new tables.

## Not built

- **A page in Den or the desktop app.** This ships as the API and the CLI commands. Nothing tells a member that a file governs their engine.
- **A marker on the Agent permissions page** for members whose five engine permissions are replaced.
- **Status per computer.** It is per member.
- **A real lock.** With `managedOpencodeConfigLock` an edit is put back and reported, as described above. Nothing stops the member from making it.
- **Checking the file against OpenCode's schema.** Den checks the shape described above. A key OpenCode does not understand, or a value of the wrong type, is delivered as written, and the engine decides what to do with it.
- **Secrets.** The file is stored and delivered as written. Do not put keys or tokens in it.
- **JSONC.** Comments and trailing commas are refused.
- **History.** Only the current version of a config is kept.

## How it was verified

- `ee/apps/den-api/test/api/managed-opencode-config.api.test.ts` covers the flag being off (every route answers 404, nothing is stored and desktops get Agent permissions in full), the wrong role, refused files, versions, another organization's configs, teams and members, an assigned member's desktop getting the file without the five replaced rule groups and with the kept ones, a member outside the assignment being unaffected, a desktop that does not say it can apply a config, member over team over everyone, the four states, a config that is still assigned, unassigning, and removal of a member and a team.
- `packages/types/test/managed-opencode-config.test.ts` covers the file check.
- `apps/server/test/managed-opencode-config.test.ts` covers the order the desktop writes the engine config in.
- `packages/cli/test/opencode-config.test.ts` covers the commands.
- The lock: the same API test covers the lock flag being off (refused, masked, reports ignored), locking and unlocking without changing the config, the desktop being told, and a report counted only for the locked version the member holds. `apps/server/test/managed-opencode-lock.test.ts` covers noticing an edit or a deletion. The 30-second check and the report were not run on a real desktop app.
- The desktop path was not run on a real desktop app against a real Den. It was verified through the function that writes the engine config and through the Den route a desktop calls.
- A request with a sign-in that is not recent was not tested for these routes; they use the same permission check as Agent permissions.
