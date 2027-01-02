# Roll out a team connector from Git

Give Operations a private Runbooks connector. Members sign in with company SSO, choose a LiteLLM model and ask it to look up a runbook. Everyone else should be unable to use that connector.

**What happens on merge?** GitHub Actions creates or updates the Operations team and connector in an existing self-hosted Den. An admin sets up sign-in, model access and membership separately. This example uses the Config API, not the older `organization.json` and `apply.mjs` script in this directory.

## 1. Define the rollout in one file

In a private deployment repository, copy [pilot.config.json](pilot.config.json) to `openwork/pilot.config.json`. Replace `https://runbooks.example.com/mcp` with your read-only MCP endpoint. Start in a test organization without an existing Operations team or Runbooks connection.

The file names the team `operations` and gives it access to Runbooks:

```json
"access": {
  "orgWide": false,
  "teams": [{ "$ref": "members.teams/operations" }],
  "members": []
}
```

Keep the keys stable across edits. `members: []` means no direct user grants on the connector. It does not empty the team.

## 2. Set up sign-in and permissions

| Who | What to do |
| --- | --- |
| Identity admin | Configure [organization SSO](../../packages/docs/cloud/sso-oidc.mdx). Verify the domain and test sign-in before requiring it. |
| Gateway admin | Add [LiteLLM with company SSO](../../packages/docs/ai-gateway/litellm-company-sso.mdx) if the private alpha is enabled. Register its callback separately from organization sign-in. Test the model with a pilot user. This version of the Config API cannot create or update LiteLLM providers. |
| Team admin | After the first apply, add the pilot user to Operations and grant the team access to the approved model in AI Gateway. The file creates a non-admin team, not its roster. |

## 3. Keep credentials out of Git

Use a read-only credential at the Runbooks server. Have your secret manager inject it into Den API as `OPENWORK_IMPORT_RUNBOOKS_KEY`. Add that exact name to `DEN_CONFIG_BLOB_SECRET_ENV_ALLOWLIST` on Den API. The file contains only a [reference](../../packages/docs/self-host/export-import-configuration.mdx#secrets):

```json
{ "$secret": "connectors.mcp/runbooks/apiKey", "env": "OPENWORK_IMPORT_RUNBOOKS_KEY" }
```

In GitHub, create an environment named `openwork-pilot` restricted to the protected `main` branch. Set `DEN_API_URL` to the HTTPS API origin and `RUNBOOKS_URL` to the approved endpoint as environment variables in GitHub's **Variables** section. Store `OPENWORK_CONFIG_TOKEN` as an environment secret. Use a [config token](../../packages/docs/self-host/export-import-configuration.mdx#config-tokens) with `config:submit` and `config:apply`, restricted to `members.teams` and `connectors.mcp`. Its owner needs view and manage permissions for both areas.

## 4. Review the change in GitHub

Copy [pilot.workflow.yml](pilot.workflow.yml) to `.github/workflows/openwork-pilot.yml` in that repository. Use a trusted runner that can reach Den for the deploy job. Require PR review for both files and the `check` job before merging. The check reads JSON without deployment secrets. It checks the team and audience, not the live Den plan.

Review the endpoint, team grants and secret reference together. Anyone with access to this shared connector can use its upstream permissions. Confirm the server itself limits the key to read-only operations.

## 5. Apply after merge

A push to `main` that changes the JSON submits a [merge-mode change request](../../packages/docs/self-host/export-import-configuration.mdx#change-requests) titled with the Git commit. The workflow waits for analysis, rejects blocked plans, skips and deletes, then approves that exact plan by hash and waits for `applied`.

If Den requires another approver, the job stops. Finish review in **Settings > Config**. On a timeout or failure, inspect the request ID and report before retrying: earlier items may already have changed.

## 6. Verify as two people

1. In **Settings > Config**, match the request to the commit. Check the team and connector results, then complete the team admin step above.
2. As a regular Operations member, sign in, select the approved model and ask: **Use Runbooks to find the first step of the staging recovery procedure.** Check the tool call and answer against the source.
3. As a regular non-member with the same model access and no other connector grants, repeat the request. The model should still answer ordinary questions but should not be able to call Runbooks.

To reverse a settings change, revert the file through another PR and verify again. Merge mode does not delete omitted resources. To withdraw access immediately, disable the connector in Den and reconcile the file before the next deployment.
