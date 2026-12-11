# Differently computers in Workbot

`workbotDifferently` defaults off on Cloud and self-hosted. Owner: reachjalil. The **Open computer** entry point stays the same. Workbot sends the selected template and requires exec, files and a browser endpoint. Differently chooses the pool and owns its lifecycle policy. The runner records the backend and sandbox for the conversation and can reopen it after a restart. Conversation Files continue to use the runner's existing storage.

## Set up an organization in Den

Den stores one Differently connection per organization: the HTTPS address, project ID, template, browser link mode (`native` or `gateway`), optional server version commit, and a project-scoped API key. Den encrypts the key at rest and never returns it to a browser. Members with **View OpenWork Models settings** or **Manage OpenWork Models** can read the Workbot settings. Organization admins need **Manage OpenWork Models** to save, test, or remove a connection.

The runner needs only its existing Den callback settings: `HEADLESS_DEN_API_URL`, `HEADLESS_DEN_CALLBACK_TOKEN` and `HEADLESS_GRANT_KEY`, set together as before. Setting up or editing a connection in Den needs no `HEADLESS_DIFFERENTLY_*` settings and no runner deploy.

1. In Differently, prepare a Linux Workbot desktop template with the current OpenWork desktop guest and browser bridge. Publish the template on the intended pools. Create a project and issue a project-scoped key.
2. In Den Admin, turn on `workbotDifferently` with an organization override for one organization. Leave the deployment default off.
3. In Den, open **Manage**, **Workbot**, then **General**. In **Where computers run**, enter the address, project ID, template, and key. The default browser link mode is `native`. Use `gateway` if the deployment provides Differently's expiring browser gateway.
4. Select **Test connection**. It checks that the key is a project key for that project with `sandboxes:read`, `sandboxes:write`, and `sandboxes:exec`. It also checks that the template has an enabled, healthy pool offering `exec`, `files`, and `ports.expose`.
5. Select **Save connection**, then open a fresh Workbot side chat and choose **Open computer**.

Use an HTTPS address such as `https://differently.example`. The address cannot contain credentials, a query, or a fragment. Den refuses private and reserved network addresses unless the deployment already allows them for admin-entered connections through `DEN_ALLOW_PRIVATE_MCP_URLS`. Only in that mode does Den also accept HTTP for loopback addresses.

## Den API

These routes use the active organization and the same permissions as the settings page. For save or test, supply a key when there is no saved connection or when the address changes. If the address is unchanged and the key is omitted, Den keeps or tests with the saved key.

| Method and route | What it does |
| --- | --- |
| `GET /v1/org/workbot-settings/differently` | Read the saved connection without the key, or see that none is saved. |
| `PUT /v1/org/workbot-settings/differently` | Save or replace the connection. |
| `POST /v1/org/workbot-settings/differently/test` | Test the supplied settings without saving them. |
| `DELETE /v1/org/workbot-settings/differently` | Remove the saved connection. |

## How the runner chooses a connection

The environment pilot still takes priority for its own organization. For other organizations, the runner resolves the conversation's organization through Den and caches the connection lookup for 30 seconds per organization. If nothing is saved, new computers use the existing provider. Workbot keeps an existing conversation's computer on its bound provider.

A changed key or template takes effect without a runner deploy. A changed address or project counts as a different connection. Conversations bound to the old connection cannot reach their computers until that address and project are restored.

## Turn off the feature or remove a connection

Turning off the flag hides **Where computers run** and all four Den API routes return `404`. Den keeps the saved connection. New Differently allocations are refused, but already opened computers on that connection can still be reopened and removed. Turning the flag back on restores the settings and allows new Differently allocations again.

If an organization uses a Den connection, removing it makes new computers use the existing provider. Conversations bound to the removed connection cannot reach their computers until the same connection is saved again. Removing a saved connection does not change the environment pilot.

## Single organization from the runner's environment

The environment option still works unchanged for one organization. The same runner can use Den connections for other organizations. Portable workspace seeds remain an environment-only setting.

Set the following on the Node headless runner. Use the deployment's secret store for the project key. Keep the current `HEADLESS_COMPUTER` settings if the deployment also serves legacy computers.

| Environment variable | Value |
| --- | --- |
| `HEADLESS_DIFFERENTLY_URL` | Differently API base URL over HTTPS |
| `HEADLESS_DIFFERENTLY_API_KEY` | Project-scoped key from the runner's secret store |
| `HEADLESS_DIFFERENTLY_PROJECT_ID` | Differently project ID matching the key |
| `HEADLESS_DIFFERENTLY_ORGANIZATION_ID` | OpenWork pilot organization ID |
| `HEADLESS_DIFFERENTLY_TEMPLATE` | Approved Differently template name |
| `HEADLESS_DIFFERENTLY_CONTRACT_COMMIT` | Verified Differently build commit advertised by `/version`. Set `1d0d2f373ebed23811501ed5f74f38bef04742cd` for this prerelease. Omit to use the legacy, metadata-free sandbox contract. |
| `HEADLESS_DIFFERENTLY_SEED_NAME`, `HEADLESS_DIFFERENTLY_SEED_VERSION` | Optional published seed name and immutable version, selected for the approved template. Set both or neither. |
| `HEADLESS_DIFFERENTLY_PORT_MODE` | `native` for the published contract or `gateway` when the deployment provides Differently's expiring browser gateway |
| `HEADLESS_DEN_API_URL`, `HEADLESS_DEN_CALLBACK_TOKEN`, `HEADLESS_GRANT_KEY` | Existing runner-to-Den callback and self-resume configuration |

**Cloud:** Configure the environment on the pilot runner, then turn on `workbotDifferently` for the selected organization in Den Admin. Set the organization override and leave the deployment default off. Deploy the matching Den API, runner and Workbot builds.

**Self-hosted Helm:** With the runner and Workbot companions already enabled, add the following values. Create the referenced Kubernetes Secret with the project key via the installation's usual secret management.

```yaml
config:
  features:
    workbotDifferently: true
headlessRunner:
  differently:
    url: https://differently.example
    organizationId: org_example
    projectId: prj_replace_with_differently_project
    template: workbot-desktop
    portMode: gateway
    contractCommit: 1d0d2f373ebed23811501ed5f74f38bef04742cd
    seedName: starter
    seedVersion: v1
    apiKeySecret: workbot-differently
    apiKeyKey: HEADLESS_DIFFERENTLY_API_KEY
```

The environment connection only applies to its configured organization, including on a shared runner. Use a fresh Workbot side chat for the first pilot computer.

## Verify the connection

For Den settings, use **Test connection**. For the environment option, run `pnpm --filter @openwork-ee/headless-runner check:differently` from an OpenWork checkout with the runner environment. It checks the project key, eligible template pools, published seed if configured, and current Den policy without creating a computer.

Portable workspace open uses the organization's connection and Den's portable policy. The runner uses the standalone sandbox flow when the server version is unpinned or does not match. Use a fresh conversation to verify portable initialization.

If there is no Differently deployment yet, the control plane setup happens in Differently. Azure and GCP operators can follow the [cloud environment guide](https://github.com/different-ai/differently/blob/pre-release/docs/guides/cloud-environments.md) and the [workspace storage guide](https://github.com/different-ai/differently/blob/pre-release/docs/guides/workspace-storage.md). For Daytona and Freestyle, connect those provider pools to a Differently control plane using its [provider setup guide](https://github.com/different-ai/differently/blob/pre-release/docs/guides/keys-and-providers.md). These are compute pool choices and do not require the control plane to run on the same provider. Use the resulting API URL, project key and template in Den, or with the seed in the runner environment. Differently owns cloud sign-in, infrastructure, Helm export and provider credentials. The [local console installation wizard](https://github.com/different-ai/differently/pull/205) is available on the Differently prerelease for Azure and GCP. Use its deployed API URL and project key in OpenWork.

## Verify and roll back

1. Verify the existing provider flow with the flag off and no existing Differently binding. Enable the flag for one configured organization, open a fresh Workbot side chat, and choose **Open computer**.
2. Check actual Differently placement, open the browser, run a command, and save and download a small conversation File under the deployed egress policy. Use the Differently deployment's idle policy, then reopen and verify the original sandbox ID and usable browser link. Restart the runner and repeat.
3. Interrupt the first create response. Retry and verify one live sandbox for the conversation. Test a wrong project key, a missing template, and a pool missing a required capability. Check that a second organization without a connection still uses the existing provider.
4. Turn the flag off in Den and verify that new Differently allocations are refused, including when a bound computer has disappeared. Verify that existing Differently computers can reopen, complete an already-admitted create, and be removed. Leave the connection configured until those computers are removed.

## Lifecycle coverage

Standalone Differently sandboxes use the installation's lifecycle policy. Portable workspace sandboxes on the checked prerelease support explicit pause, reopen and checkpoint recovery, subject to pool capabilities. Differently disables automatic idle and maximum-run limits for those workspace sandboxes. Workbot leaves that policy with Differently, so automatic idle pause for portable workspaces remains a provider capability gap.

## Update the computer image

Publish an image containing the matching OpenWork desktop guest and update the Differently template's pool mapping. New allocations and workspace restores use the current mapping. Existing computers can reopen with their installed image while its guest protocol remains compatible. A compatible guest bundle update installs in place when Workbot opens the computer and preserves its sandbox ID.

Changing an image does not replace an existing sandbox automatically. For a portable workspace, quiesce writers and verify a committed checkpoint before replacing the runtime. Use Differently's managed move to another eligible pool, or use the operator-controlled recovery path after the source has ended. The public move operation requires a different destination pool. Workbot blocks its generic rebuild action on Differently computers so an image mismatch cannot delete the only writer. Confirm the replacement opens with the new image and the expected project-file digest before rolling the image out more broadly.

## Compatibility and release alignment

- Published Differently prerelease `v0.1.0-rc.1` at `ee8cdffa6c3ba1d4394f7e095f3996f6c577d2e7` defines project identity, template discovery, sandbox lifecycle, idempotent create, and native browser port URLs. Adapter fixtures cover that contract.
- Differently `pre-release` at `cb9ef0081ede58610d250626ff7afbec0d1764e0` adds placement preview and gateway browser grants. Adapter fixtures cover expiring grant responses. Placement-preview server tests ran against that exact commit.
- Differently `pre-release` at `1d0d2f373ebed23811501ed5f74f38bef04742cd` documents workspace open, project storage, and metadata. The runner verifies the configured commit and probes workspace listing before using workspace open. It uses the workspace result to report whether processes survived or files were restored, with the last checkpoint time.
- Workspace create has no idempotency key. OpenWork records the create attempt before sending it. After an ambiguous response it stops and asks the operator to reconcile the attempt. It never submits another create or uses display metadata to adopt a workspace. Subsequent opens persist an idempotency key and operation ID so retries follow the same operation.
- Workspace metadata contains the authorized OpenWork organization, user and conversation IDs where available. Differently keeps it with verified workspace usage across sandbox replacement. Its project and organization records continue to determine access and accounting. Sandbox-only launches send metadata after the same build compatibility check.

The [portable workspace demo](../portable-workbot-workspaces/README.md) tracks seed, checkpoint and cross-cloud acceptance.

Live Azure and GCP browser links, deployed Files egress, and the full workspace round trip remain to be verified. Record deployment revisions and placements with the result. Keep credentials and browser grants out of evidence.
