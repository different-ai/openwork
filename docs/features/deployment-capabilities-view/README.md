# Control map

`deploymentCapabilitiesView` is off by default on Cloud and self-hosted installations. Turn it on for one workspace in platform admin, then open Settings > Control map as a member with Edit organization settings (`organization.update`). Turning the preview off removes the navigation entry and setup facts. It does not undo policy changes an admin deliberately saved.

![Workbot setup and policy actions](workbot.png)

Each row separates the deployment from workspace policy and the most recent service check. Expand a row to see the next owner, deployment impact and verification step. Copy instructions uses fixed labels and guidance, never addresses, credentials, people, provider names or raw errors. Expand an Automation row to change that placement's workspace policy, or Workbot to change the Everyone default. Changes save immediately through the existing controls. Gateway links to providers or access, and Computers opens the VM inventory. Reload settings reloads the workspace. For authorized platform administrators the map uses the same service checks and cooldown as Admin > Services. Other admins see only cached results; they cannot start deployment checks.

| Capability | Evidence | Boundary |
| --- | --- | --- |
| AI Gateway | Deployment management switch, cached service health, active grant definitions | An active grant does not prove that a given person can use a model. |
| Desktop Automations | Runtime, Desktop switch and workspace policy | The member's computer still has to be signed in. |
| Cloud Automations | Runtime, runner configuration and health, workspace policy | A browser Workbot is not required. |
| Workbot | Public address, runner, team settings and workspace provider requirements | Check the intended member's actual model access separately. |
| Cloud Computers | Registered VMs and online count from the Computers inventory when authorized, plus size presets for new machines | A missing size preset does not imply an existing VM is unusable. This is not a launch test. |

No per-capability purchase state is inferred from a plan name. No new credentials, installation-wide diagnostic permission, cluster access, or cross-workspace access is granted. If a source is missing or stale, verify it separately before promising access.

![Desktop policy in place](automation.png)

## Verify

Run `pnpm evals:e2e den-control-map` against the branch, plus the Den API `test/api/control-map.api.test.ts` on disposable MySQL. Confirm that the unflagged workspace and a non-admin do not receive the new facts. Verify a disabled Workbot policy with a missing runner and copy the instructions. No member policy should change.

![Control map off](off.png)
