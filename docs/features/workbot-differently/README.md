# Differently computers in Workbot

`workbotDifferently` defaults off on Cloud and self-hosted. Owner: reachjalil. The **Open computer** entry point stays the same. Workbot sends the selected template and requires exec, files and a browser endpoint. Differently chooses the pool and owns its lifecycle policy. The runner records the backend and sandbox for the conversation and can reopen it after a restart. Conversation Files continue to use the runner's existing storage.

## Configure an installation

Prepare a Linux Workbot desktop template in Differently, including the current OpenWork desktop guest and its browser bridge. Publish the template on each intended pool. Create a dedicated Differently project for the OpenWork pilot organization. Issue a project-scoped key with `sandboxes:read`, `sandboxes:write`, and `sandboxes:exec`. Use the deployment secret store for that key. A runner can serve one Differently pilot organization and can still serve other organizations with its existing provider.

Set the following on the Node headless runner. Keep the current `HEADLESS_COMPUTER` settings if the deployment also serves legacy computers.

| Environment variable | Value |
| --- | --- |
| `HEADLESS_DIFFERENTLY_URL` | Differently API base URL over HTTPS |
| `HEADLESS_DIFFERENTLY_API_KEY` | Project-scoped key from the runner's secret store |
| `HEADLESS_DIFFERENTLY_PROJECT_ID` | Differently project ID matching the key |
| `HEADLESS_DIFFERENTLY_ORGANIZATION_ID` | OpenWork pilot organization ID |
| `HEADLESS_DIFFERENTLY_TEMPLATE` | Approved Differently template name |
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
    organizationId: org_01j00000000000000000000000
    projectId: prj_replace_with_differently_project
    template: workbot-desktop
    portMode: gateway
    apiKeySecret: workbot-differently
    apiKeyKey: HEADLESS_DIFFERENTLY_API_KEY
```

On a self-hosted installation with multiple organizations, the runner's configured organization and project still determine which conversations can use the connection. Use a new Workbot side chat for the first pilot computer. Workbot keeps an existing conversation's computer on its previously bound provider.

## Verify and roll back

1. With the flag off, open Workbot as the pilot and as a second organization. Verify the existing provider flow. Enable the pilot flag, open a fresh pilot side chat and choose **Open computer**.
2. Check actual Differently placement, open the browser, run a command, and save and download a small conversation File under the deployed egress policy. Use the Differently deployment's idle policy, then reopen and verify the original sandbox ID and usable browser link. Restart the runner and repeat.
3. Interrupt the first create response. Retry and verify one live sandbox for the conversation. Verify a wrong project key, a missing template, and a pool missing a required capability. Ensure the second organization stays on its existing provider.
4. Turn the flag off in Den. A new Differently allocation is refused, including when a bound computer has disappeared. Existing Differently computers can reopen, complete an already-admitted create, and be removed. Leave the connection configured until those computers are removed. Changing the configured URL, organization, or project prevents access to old bindings until the original connection is restored.

## Compatibility and release alignment

- Published Differently prerelease `v0.1.0-rc.1` at `ee8cdffa6c3ba1d4394f7e095f3996f6c577d2e7` defines project identity, template discovery, sandbox lifecycle, idempotent create, and native browser port URLs. Adapter fixtures cover that contract.
- Differently `pre-release` at `cb9ef0081ede58610d250626ff7afbec0d1764e0` adds placement preview and gateway browser grants. Adapter fixtures cover expiring grant responses. Placement-preview server tests ran against that exact commit.
- Differently workspace candidate `017216b413c3c84dba4699a6db3cf4eb3c6c32ad` adds seed publication, checkpoints and idempotent operations for an existing workspace. Its attach and recovery API requires an explicit destination and workspace creation has no exposed idempotency key. The `portableWorkbotWorkspaces` flag remains off until the release provides a verified workspace-open decision and recovery identity. The [portable workspace demo](../portable-workbot-workspaces/README.md) tracks seed, checkpoint and cross-cloud acceptance.

Live Azure and GCP browser links, deployed Files egress, and the full workspace round trip remain to be verified. Record deployment revisions and placements with the result. Keep credentials and browser grants out of evidence.
