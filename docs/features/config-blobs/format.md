# Blob format (draft v1)

A blob is one JSON file. It may hold the whole org or any set of area keys. The same format is used for export, upload, the "before" snapshot and revert.

## Envelope

```jsonc
{
  "$schema": "https://openworklabs.com/schemas/config-blob/v1.json",
  "format": "openwork.config-blob",
  "formatVersion": 1,

  "exportedAt": "2026-11-09T18:00:00Z",
  "source": {
    "deployment": "cloud",              // cloud | self_hosted
    "instanceId": "ins_…",              // stable per Den install
    "appVersion": "0.19.2",
    "organization": { "id": "org_01h…", "slug": "acme", "name": "Acme" }
  },

  "scope": ["ai-gateway.providers", "members.teams"],   // what this blob owns; see below
  "baseHash": "sha256:…",              // hash of the source org's config, over the whole scope, at export

  "areas": {
    "members": {
      "teams": { "items": [ /* items */ ] }
    },
    "ai-gateway": {
      "providers": { "items": [ /* items */ ] }
    }
  },

  "secrets": [ /* index of every $secret placeholder, for the input step and for scripts */ ]
}
```

### `scope`

- `scope` lists the area keys this blob **owns**. Only those areas are diffed. In `mirror` mode, only those areas can lose items.
- An area *in* `scope` with `"items": []` means "this area should be empty". That only causes deletes in `mirror` mode.
- An area *not* in `scope` is never touched, even if the blob refers to it (references are resolved, not written).
- A whole-org export lists every exportable key.

## Items

```jsonc
{
  "id": "ipr_01h8x…",                    // source TypeID. Matching tier 1; reused on create if free
  "key": "anthropic-prod",               // optional. externalKey where the resource has one
  "name": "Anthropic (prod)",            // display name. Never an identity on its own
  "rev": "sha256:…",                     // hash of the normalized spec, name and key at export time (three-way base)

  "spec": {                              // the portable, editable part. One schema per area, versioned
    "providerId": "anthropic",
    "baseUrl": "https://api.anthropic.com",
    "models": [ { "id": "ipm_…", "modelId": "claude-sonnet-4", "enabled": true } ],
    "access": {
      "orgWide": false,
      "teams": [ { "$ref": "members.teams/tem_01h…", "name": "Platform" } ]
    },
    "credentials": {
      "apiKey": { "$secret": "ai-gateway.providers/ipr_01h8x…/credentials.apiKey", "set": true }
    }
  }
}
```

**Rules:**

- `spec` is produced by an **allowlist serializer** per area. It never contains:
  - database IDs of runtime rows
  - timestamps
  - `createdBy` / `updatedBy`
  - derived or cached fields
  - secrets
- Child rows (models, entries) are nested inside the parent and carry their own `id` so they can be matched too. Where child ids are instance-specific and a re-import into another organization must still match them (AI provider model groups and credential sets), the area's `comparableSpec` compares them by name instead (name and id when two share a name), and access grants name them by that label; the file keeps the ids, so a move to another instance reuses them.
- Unknown fields on upload are an error (strict schema), so typos don't get dropped silently.
- `rev` and `id` may be removed by someone writing a blob by hand. The item is then matched by the lower tiers and treated as having no base (two-way diff).

## Identity

There are three ways to identify an item, used in this order (details in [mapping.md](./mapping.md)):

1. **`id`**: the TypeID. It's globally unique (UUIDv7), so it means the same thing on any instance.
   - **When a create on import can reuse the source `id`, it does**, if that ID isn't taken anywhere on the target. Cloud → self-hosted → cloud then round-trips with identical IDs and every later import matches exactly.
   - If the ID is taken (for example, the blob is imported into a *second* org on the same instance, which is a clone), we create a new ID and write an **alias** row: `config_blob_alias(org_id, area, source_instance_id, source_id → local_id)`. This plays the role of Terraform state.
2. **`key`**: user-chosen and stable (`^[a-z0-9][a-z0-9._-]{0,127}$`, the existing `externalKey` rule). Today only teams, BYOK providers, MCP connections, desktop policies and marketplaces have one. Proposal: add `external_key` to every exportable root resource over time. It is optional, and makes hand-written blobs easy.
3. **Natural key**: declared per area (e.g. team name, MCP URL, permission set `default_key`). Used only when it is **unique on both sides**.

`name` is for people. On its own it's only ever used to *propose* a match.

## References

```json
{ "$ref": "<area>/<id or key>", "name": "<hint, ignored on import>" }
```

- A reference to an item **in the same blob** resolves to whatever that item maps to.
- A reference to an area **not in the blob** is looked up on the target: `id` → alias → `key` → unique natural key → proposed match.
- People are referenced by email: `{ "$ref": "people/ada@example.com" }`. They resolve to target members, or to planned creates/invitations when `members.people` is in the blob. Otherwise a missing person is *unresolved*: invite them, or drop them from the grant.
- Only callers who may view the `members.people` area (its `teams.view` permission, within a config token's areas) see other members' emails and names. Everyone else gets people as member ids with no name: `{ "$ref": "people/om_…" }`, in exports and before-snapshots, and with emails and person names hidden in plans, dry runs, summaries and apply reports. Revs and `baseHash` are computed before this, so they match either way. On import a member id resolves only to a member of the target organization (compared as that member's email, so re-importing such an export into its own organization changes nothing). Elsewhere it is unresolved: choose a member or drop it; an id can't be invited.
- Free-text references in the current schema (e.g. `org_default_model.provider_id` = `openwork` | `lpr_…` | `ipr_…`) are turned into proper `$ref`s by the adapter.

## Secrets

```json
{ "$secret": "<stable path>", "set": true }
```

- Exported for every secret field, whether or not a value is stored. `set` tells the importer whether the source had one.
- A placeholder with `"set": false` and no other instruction is not asked about: the source had no value to bring, so a value the target already holds is kept and an empty one stays empty. One with `"set": true`, or without `set` (a hand-written file), needs a decision before approval.
- Paths are stable, so a blob edited and uploaded again keeps its placeholders (as Auth0 does with `AUTH0_PRESERVE_KEYWORDS`).
- Ways to fill a placeholder on upload:

| Form | Meaning |
|---|---|
| `{ "$secret": "…", "keep": true }` | keep the target's current value (only if the item matched and has a value) |
| `{ "$secret": "…", "env": "OPENWORK_IMPORT_ANTHROPIC_KEY" }` | resolved on the server from an environment variable. Self-hosted only, behind an operator allowlist, and only for names starting with `OPENWORK_IMPORT_` |
| `{ "$secret": "…", "value": "sk-…" }` | **only accepted through the inputs endpoint or UI**, never stored inside the blob (see [change-requests.md](./change-requests.md#secret-inputs)) |
| `{ "$secret": "…", "unset": true }` | create without it. The item is marked "needs setup" in the UI |

- Secrets are never in the diff text. The plan shows only `secret: will keep / will set / missing`.
- Whole encrypted JSON blobs that mix config and secrets (`sso_provider.oidc_config`) are split by the adapter: non-secret fields go in `spec`, secret fields become placeholders.
- A raw value pasted at a secret field is replaced by `[redacted]` before anything diffs, hashes or stores the spec, and makes the request `invalid`. Secret fields are matched along the spec's structure (a `*` map key matches one key whatever it holds); keys of a secret map (`credentials.apiKeys.*`) may not contain `.`, `[` or `]`.
- **Credentials in URLs** (area `redactCredentials`): the same treatment for credentials in fields that are not secret fields but could carry one, where the resource's own route refuses them. `connectors.mcp` `url` (user name or password, or `access_token`, `api_key`, `client_secret`, `token`, `refresh_token`, `id_token`, `code_verifier` in the query, the rule of `POST/PUT /v1/mcp-connections`) and `oauth.manualOAuthEndpoints.*`; `ai-gateway.providers` `settings.upstreamBaseUrl` (user info or any query). An export shows a credential found in a URL saved before the route refused it as `[redacted]`; a write of such a URL (create, URL change, or any update of a connection whose saved URL has one) is blocked at plan time and refused by apply, as the route refuses it.

## Hashes

- `rev` = `sha256(canonicalJson({ spec without $secret values, name, key }))` (`itemRev`); areas whose names are derived (people) leave the name out. A rename on the target after export is therefore a change there, and a rename only in the blob is an edit. Canonical JSON: sorted keys; arrays in a defined order per field (ordered lists stay ordered, sets are sorted by id).
- `baseHash` = hash over the sorted `(area, id, rev)` of everything in `scope` at export.
- On the target we compute the same values from the current state. That lets us run the three-way diff and detect drift (see [mapping.md](./mapping.md#three-way-diff)).
- **Hashes in files already written must keep meaning the same thing.** An area's `informationalFields` are left out of `rev`, and `comparableSpec` changes what is hashed, so neither may be changed for a field that already ships: every older file and before-snapshot would read as changed. A *new* field may be informational (`workbot.settings` `gatewayModel`). For an existing field an import must never write on its own (how a person signs in, the kind of a stored key), an area lists it in `derivedFields`: never planned as a change, still part of `rev`.

## Versioning

- `formatVersion` is for the envelope. Each area has its own `specVersion` in the registry.
- Importers accept old area versions through per-area upgrade functions (like the Drizzle snapshot upgraders). They refuse newer versions they don't know, unless the admin forces it and the unknown fields are listed.
- `source.appVersion` far ahead of the target is a warning on the plan, not a hard error.

## Size and storage

- Inline JSON config files are limited to 5 MiB, at most 2,000 items per area and 20,000 in all. Specs may nest at most 32 levels, and the keys `__proto__`, `constructor` and `prototype` are refused anywhere in `areas`.
- **Large skill supporting files (`.zip` archive):** Skill supporting files may be up to 10 MiB per file, 30 MiB total per skill, and 500 files per skill (matching the skill storage limits). When all exported skill supporting files fit within the 5 MiB JSON ceiling, `GET /v1/config-blobs/export` returns a single `.json` file with inline file entries (`{ path, text }` or `{ path, base64 }`). When skill supporting files exceed 5 MiB (or `?format=zip` is requested), export automatically switches to a single streaming `.zip` archive containing:
  - `blob.json`: the standard `openwork.config-blob` v1 JSON where skill `content.payload.files` entries are compact `{ path, sha256, size }` references;
  - `assets/<sha256>`: one raw copy of each unique referenced supporting file, deduplicated across skills.
- **Upload and integrity:** Both Settings › Config and the `openwork config` CLI accept `.json` and `.zip` exports as a single upload. For `.zip` archives, the client verifies each referenced `assets/<sha256>` entry's CRC32, size, and SHA-256, checks which digests are already stored (`POST /v1/config-blobs/skill-files/check`), uploads each missing file as raw bytes (`PUT /v1/config-blobs/skill-files/:sha256`, capped at 10 MiB per request so transfers stay well below the 32 MiB web proxy cap), and then submits `blob.json` to `POST /v1/config-blobs/change-requests`. The server verifies every referenced `{ path, sha256, size }` in `skill_file_blob` before creating the change request, during analysis, and at apply time, failing before review on any missing or damaged file rather than dropping files silently. Small `.json` exports with inline `{ path, text }` or `{ path, base64 }` entries continue to work unchanged.
- **Server storage and abandoned imports:** Stored change-request blobs, merge bases (`config_blob_export.blob`), plans, executions, and before-snapshots keep only `{ path, sha256, size }` references (never inlining attachment bytes into encrypted `MEDIUMTEXT` JSON columns), while file bytes live encrypted at rest in the organization's content-addressed `skill_file_blob` table keyed by `(organization_id, sha256)`. If an import is abandoned, cancelled, or fails before apply, any uploaded `skill_file_blob` rows remain encrypted in the target organization's blob store, are deduplicated if the archive is uploaded again, cannot be accessed or attached by any member or agent until an applied change request writes a skill version referencing them, and are removed when the organization is deleted.
