# Model defaults by experience

- Feature key: `experienceModelPreferences`
- Deployments: Cloud and self-hosted; off by default on both
- Owner: [benjaminshafii](https://github.com/benjaminshafii)

Organization model admins can preview and save ordered Gateway model defaults for Workbot, Slack, new desktop chats, personal-agent chats, and routines. Changing the list for one experience does not change another. A list changes the default, not what anyone can access or spend.

## Try it

Turn the feature on for a test organization in **Platform Admin → Organizations → Features**. Use a configured Gateway and at least two test members with different model grants. Enable each experience separately and set up its accounts before testing it. For example, preview a Workbot list with two real catalog IDs, where only one member can use the first choice:

```sh
openwork models default primary-model fallback-model --for workbot --everyone --dry-run
```

The preview should show one first choice and one fallback, with a reason for the skipped model. Members who cannot use Workbot should appear as off or needing setup, not as blocked by the model list. Run without `--dry-run` to save, then check `openwork models explain <member-id> --for workbot` and `openwork models validate`. Use `--teams` for a team list or `--inherit` to remove a list at the selected scope. Prefer fixing blocked or unverified results before saving; `--allow-blocked` acknowledges the preview, not a bypass at runtime. Try real turns as both members and verify model choice and Gateway attribution. Repeat for each supported experience before broadening the rollout.

## How it interacts with existing settings

- Workbot and Your agent still respect their existing controls. Slack still requires connector access, the assistant to be enabled, and the speaker's linked account. Agent and routine access, ownership, and sharing rules still apply. Turning on these preferences does not turn on any experience or replace its flags.
- An explicit chat model or pinned run model wins. Otherwise the team list replaces the organization list; conflicting team lists use the organization setting. No applicable list means the experience keeps its legacy behavior. Desktop defaults apply only to new chats and do not restrict the model picker.
- Lists store provider instance and upstream catalog model IDs. Selection uses the real signed-in or linked member for a turn, or the existing run-as member for a routine, even if it delivers to Slack. The runtime checks that person's grants, compatibility, and credentials. It skips confirmed mismatches in order but stops if it cannot verify eligibility or if the list is exhausted; it never appends another list or borrows anyone else's access.
- Existing spending enforcement stays in place. A hard limit on the selected model stops dispatch, not just that candidate. There is no fallback to a different model, provider, or payer to avoid the limit. Resumes retain the original member and model and must reauthorize before continuing.

## Rollout and recovery

Start with an internal organization override. In a member canary, enable the relevant admins and test members, since admin operations and execution have different callers. Verify preview and execution agree, including a revoked grant, missing credentials, a team conflict, and an exhausted hard limit. Confirm pinned runs and resumes stay bound to the original model and member. Expand one organization at a time; enable for everyone on a deployment only after these checks pass there. Self-hosted operators can set the deployment lock with `config.features.experienceModelPreferences`.

Use the feature usage view to check which enabled members exercised gated routes and runtime selection. Record actual use, not screen impressions: count admin requests through the feature guard and mark `experienceModelPreferences` at runtime selection for the affected member, including background routines that consume a list. Separately, watch blocked and unverified decisions, dispatch errors, and Gateway spend attribution during pilots. A spike in refusals or a mismatch between preview and dispatch is a reason to pause expansion.

For a bad rollout, use **Turn off everywhere** on the deployment's Features page. It takes precedence over operator, member, and organization settings. The administration API stops serving the preference controls; new, unpinned selections go back to each experience's existing defaults. Saved lists and legacy settings stay intact. Do not cancel or reroute running turns; any resume keeps its original binding and must pass current authorization and spending checks. Validate the fix in a separate test deployment. Before clearing the kill switch, review the operator lock, member and organization overrides, and the everyone setting so clearing it does not restore broad access. Re-enable one test organization and validate its saved lists before expanding again.
