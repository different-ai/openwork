# Control map

`deploymentCapabilitiesView` is off by default on Cloud and self-hosted installations. Turn it on for one workspace in platform admin, then open Settings > Control map as a member with Edit organization settings (`organization.update`). Turning it off removes the navigation entry and setup facts. No service, permission, plan or workspace setting changes.

![Workbot setup and policy actions](workbot.png)

Each row separates the deployment from workspace policy and the most recent service check. Expand a row to see the next owner, deployment impact and verification step. Copy instructions uses fixed labels and guidance, never addresses, credentials, people, provider names or raw errors. View settings opens an existing control when permitted. Refresh reloads the workspace and its cached health snapshot; it does not start a service probe. Run actual checks in Diagnostics as an installation administrator.

| Capability | Evidence | Boundary |
| --- | --- | --- |
| AI Gateway | Deployment management switch, cached service health, active grant definitions | An active grant does not prove that a given person can use a model. |
| Desktop Automations | Runtime, Desktop switch and workspace policy | The member's computer still has to be signed in. |
| Cloud Automations | Runtime, runner configuration and health, workspace policy | A browser Workbot is not required. |
| Workbot | Public address, runner, team settings and workspace provider requirements | Check the intended member's actual model access separately. |
| Cloud Computers | Computer setup rollout and configured machine sizes when authorized | This is Den computer provisioning, not Workbot sandbox connectivity or a launch test. |

No per-capability purchase state is inferred from a plan name. No new credentials, installation-wide diagnostic permission, cluster access, or cross-workspace access is granted. If a source is missing or stale, verify it separately before promising access.

## Verify

Run `pnpm evals:e2e den-control-map` against the branch, plus the Den API `test/api/control-map.api.test.ts` on disposable MySQL. Confirm that the unflagged workspace and a non-admin do not receive the new facts. Verify a disabled Workbot policy with a missing runner and copy the instructions. No member policy should change.

![Control map off](off.png)
