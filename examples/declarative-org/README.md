# Manage a Den team from Git

Infrastructure provisioning brings Den up. This example reconciles a setting **inside** an existing Den organization: rename a team without changing its ID. It uses [apply.mjs](apply.mjs) and the `teams` section of [organization.json](organization.json), so no model provider, connector, or identity provider is needed.

## Before you start

- Use a disposable organization on a [self-hosted Den](../../packages/docs/start-here/self-host.mdx) with the keyed teams API (v0.18.43+), Node.js 24+, and `jq`. Run the commands from this directory in the same shell.
- Set `DEN_API_URL` to the Den **API** origin (HTTPS for remote Den). Have your secret manager or CI inject `DEN_API_KEY` with an [organization API key](../../packages/docs/cloud/api-keys.mdx) for that test organization. The issuing member needs `teams.view` and `teams.manage`. Keep keys out of Git and logs; turn off shell tracing.
- For the first run, make sure neither the `platform` key nor either example team name is in use. The script won't adopt an existing team by name. Use one writer per managed resource and don't use this workflow for SCIM-managed teams.

## Review, apply, and verify

Extract just the example team. Inspect the resulting manifest before running `apply.mjs`: it writes directly, with no dry-run or approval step. `memberIds: []` is intentional for this new test team. On an existing team, the write replaces membership, so review the full list even when only changing the name.

```sh
work=$(mktemp -d)
manifest="$work/organization.json"
jq '{version, teams: {platform: .teams.platform}}' organization.json > "$manifest"
cat "$manifest"
```

Apply the baseline and read the team back by key. The first apply should print `created teams/platform`.

```sh
read_team() {
  node --input-type=module <<'JS'
const url = new URL('/v1/teams/by-key/platform', process.env.DEN_API_URL);
const response = await fetch(url, {
  headers: { 'x-api-key': process.env.DEN_API_KEY }, redirect: 'error',
});
if (!response.ok) throw new Error(`Team read failed: HTTP ${response.status}`);
console.log(JSON.stringify((await response.json()).team));
JS
}

node apply.mjs "$manifest" && before=$(read_team | jq -er '.id')
```

Change only `teams.platform.name`, keeping the key `platform`. Review the diff. In a Git workflow, keep the team-only manifest in version control and have CI apply the reviewed revision after merge, with overlapping applies disabled.

```sh
renamed="$work/renamed.json"
jq '.teams.platform.name = "Platform Engineering"' "$manifest" > "$renamed"
diff -u "$manifest" "$renamed" || test "$?" -eq 1  # 1 means the files differ.
```

Run this block twice. Each apply should print `updated teams/platform`, and each read-back should show `true`: same ID, new name, and unchanged empty membership. The second apply still issues a PUT; repeatable identity does not mean zero writes.

```sh
node apply.mjs "$renamed" && read_team | jq -e --arg id "$before" '
  .id == $id and .externalKey == "platform" and
  .name == "Platform Engineering" and .memberIds == []
'
```

## Undo and go further

For this rename, reapply the baseline (`node apply.mjs "$manifest"`) or revert the Git change and apply the reverted revision. Read the team by key again and confirm the original name and ID. Omitting an entry does **not** delete it, so reverting a commit that introduced a resource won't remove it. Deletion is a separate, explicit operation; recreating a deleted key yields a new ID. A multi-resource apply isn't atomic: if it stops partway through, inspect what changed before retrying. Reapplying Git doesn't recover prior secrets or undo effects outside the managed configuration.

- **Apply the full sample:** Review [required inputs and permissions](../../packages/docs/self-host/declarative-configuration.mdx) for the legacy custom model provider, MCP connections, desktop policy and marketplace metadata. Keep only placeholders in Git. The script expands `${VAR}` strings from the job environment before writing and fails if a variable is missing.
- **Configure LiteLLM with company SSO (private alpha):** This script does not recreate a Gateway OIDC provider or rotate its client secret. Once enabled for your organization, use the [LiteLLM provider API](../../packages/docs/ai-gateway/litellm-company-sso.mdx#api) and [check sign-in](../../packages/docs/ai-gateway/litellm-company-sso.mdx#check-your-setup). Changing the client secret signs members out.
- **Review a server-generated plan:** Use the separate [export/import workflow](../../packages/docs/self-host/export-import-configuration.mdx) for planning and approval. It uses a different file format.
