# Den: team rollout readiness

- Feature: `teamRolloutReadiness`
- Deployment: Cloud only; default **off**
- Owner: `benjaminshafii`

## What it checks

In Den, go to **Members → Teams → select a team → Models → Check rollout**. The check is for a specific team, not the **Everyone** view. It requires both existing permissions: `teams.view` and `gateway_providers.view`.

**Assigned** means a joined member has a saved grant through an active provider, active credential set and active group listing at least one model. It can come from the person, any of their teams or **Everyone**. With several active providers, select one to narrow the results. Recheck fetches a new snapshot and resets the filter.

**Invited** means there is an invitation reference but no joined account. Check the invitation in Members; this is not a claim that it is unexpired. Unresolved membership appears as **Unknown**. Incomplete directories or inconsistent provider definitions can prevent the check from returning results.

This is a read-only check of configured access. It does not change membership, invitations, or grants, check personal sign-ins, or run workflows.

## Local proof

`pnpm evals:e2e team-rollout-readiness --local` exercises a synthetic team in Den. The check distinguishes a direct assignment from a team-wide grant. Selecting a different provider shows that neither team member has that assignment.

![Team member assignments in Den](./assignments.png)

[One provider selected](./filtered.png) · [Feature off](./off.png) · [Viewer missing provider access](./locked.png)

## Rollout and kill switch

Enable the flag for one Cloud test organization in platform `/admin` before widening rollout. Disable it for that organization to roll back locally, or use the flag's kill switch to disable the check across Cloud. With the feature off, the action is hidden and the check is unavailable. No stored data needs cleanup.

## What to verify

- With the flag on and both permissions present, the action appears on a specific team's Models tab, but not on **Everyone**. A viewer missing either permission cannot run the check.
- Using synthetic members, verify each grant path independently: direct, team, and **Everyone**. Verify that an explicit pending invite, an inactive or absent grant, and missing data are never reported as ready.
- With the flag off or killed, verify that the action is hidden and the check cannot be called directly. Confirm that membership and provider assignments remain unchanged.
