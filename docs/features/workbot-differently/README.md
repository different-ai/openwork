# Differently computers in Workbot

Use Differently to run new Workbot computers on your infrastructure, for example when Workbot needs to operate Chrome. Skip this setup for chat and connected apps, or if your current computer provider meets your needs.

`workbotDifferently` defaults off on Cloud and self-hosted. Owner: reachjalil.

- **Workbot service:** On a self-hosted deployment, first set up Workbot and the headless runner with working AI Gateway model access. Start with [Set up Workbot on Kubernetes](../../../packages/docs/self-host/workbot-kubernetes.mdx) and see the [headless runner README](../../../ee/apps/headless-runner/README.md) for runner details.
- **Sandbox capacity:** For **Open computer** on Differently, you also need a reachable Differently API, a project and project key, and a Linux Workbot desktop template published on a ready pool that supports command execution, file access and a browser endpoint. Follow [Run sandboxes on your own server](../../../packages/docs/self-host/sandbox-link.mdx) to choose how to connect it.

The **Open computer** entry point stays the same. Differently chooses the pool and manages its lifecycle policy. The runner records the backend and sandbox for the conversation so it can reopen the computer after a restart. Conversation Files continue to use the runner's existing storage.

## Use the organization's sandbox link

Workbot is one consumer of the [organization sandbox link](../sandbox-link/README.md). See that guide for setup, API routes and the order in which Den chooses a link. In Differently, prepare a Linux Workbot desktop template with the current OpenWork desktop guest and browser bridge. Publish the template on the intended pools.

To try Workbot on the link, turn on `workbotDifferently` for the organization in Den Admin. Open a fresh Workbot side chat and choose **Open computer**. The runner needs its existing Den callback settings: `HEADLESS_DEN_API_URL`, `HEADLESS_DEN_CALLBACK_TOKEN` and `HEADLESS_GRANT_KEY`. A link set in Den requires no `HEADLESS_DIFFERENTLY_*` settings or runner redeploy.

Workbot keeps an existing conversation's computer on its bound provider. Turning off `workbotDifferently` stops new Differently allocations for Workbot. It does not hide or delete the organization's sandbox link, and existing Differently computers can still reopen and be removed. Keep the original link configured until the bound computers are removed. Changing the address or project can make old bindings unreachable until the original link is restored.

## Single organization from the runner's environment

The environment option still works unchanged for one organization's Workbot computers. The same runner can use sandbox links from Den for other organizations. Portable workspace seeds remain an environment-only setting.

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

**Cloud:** Configure the environment on the pilot runner, then turn on `workbotDifferently` for the selected organization in Den Admin. Set the flag for that organization and leave the flag off for everyone else. Deploy the matching Den API, runner and Workbot builds.

**Self-hosted Helm:** With the runner and Workbot companions already enabled, add the following values. Create the referenced Kubernetes Secret with the project key via the installation's usual secret management.

```yaml
config:
  features:
    workbotDifferently: true
headlessRunner:
  differently:
    url: https://differently.example
    organizationId: org_example
    projectId: prj_example
    template: workbot-desktop
    portMode: gateway
    contractCommit: 1d0d2f373ebed23811501ed5f74f38bef04742cd
    seedName: starter
    seedVersion: v1
    apiKeySecret: openwork-sandbox-link
    apiKeyKey: HEADLESS_DIFFERENTLY_API_KEY
```

The environment connection only applies to its configured organization, including on a shared runner. Use a fresh Workbot side chat for the first pilot computer.

## Verify the connection

For a link set in Den, use **Test connection** in **Settings › Where sandboxes run**. For the environment option, run `pnpm --filter @openwork-ee/headless-runner check:differently` from an OpenWork checkout with the runner environment. It checks the project key, eligible template pools, published seed if configured, and current Den policy without creating a computer.

Portable workspace open uses the resolved link and Den's portable policy. The runner uses the standalone sandbox flow when the server version is unpinned or does not match. Use a fresh conversation to verify portable initialization.

If there is no Differently deployment yet, the control plane setup happens in Differently. Azure and GCP operators can follow the [cloud environment guide](https://github.com/different-ai/differently/blob/pre-release/docs/guides/cloud-environments.md) and the [workspace storage guide](https://github.com/different-ai/differently/blob/pre-release/docs/guides/workspace-storage.md). For Daytona and Freestyle, connect those provider pools to a Differently control plane using its [provider setup guide](https://github.com/different-ai/differently/blob/pre-release/docs/guides/keys-and-providers.md). These are compute pool choices and do not require the control plane to run on the same provider. Use the resulting API URL, project key and template in Den, or with the seed in the runner environment. Differently owns cloud sign-in, infrastructure, Helm export and provider credentials. The [local console installation wizard](https://github.com/different-ai/differently/pull/205) is available on the Differently prerelease for Azure and GCP. Use its deployed API URL and project key in OpenWork.

## Verify and roll back

1. Verify the existing provider flow with the flag off and no existing Differently binding. Enable the flag for one configured organization, open a fresh Workbot side chat, and choose **Open computer**.
2. Check actual Differently placement, open the browser, run a command, and save and download a small conversation File under the deployed egress policy. Use the Differently deployment's idle policy, then reopen and verify the original sandbox ID and usable browser link. Restart the runner and repeat.
3. Interrupt the first create response. Retry and verify one live sandbox for the conversation. Test a wrong project key, a missing template, and a pool missing a required capability. With no deployment default, check that a second organization without a link still uses the existing provider.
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
