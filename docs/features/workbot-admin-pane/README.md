# Workbot admin pane

Feature key: `workbotAdminPane` · Deployments: cloud, self-hosted · Default: off · Author: @benjaminshafii

## What changes

In Den, **Manage → Workbot settings** sits beside **AI Gateway** and opens Everyone's defaults. Viewers who already have access to Workbot settings in Teams can pick a team within the same page. They see only teams they can access. Viewers with standalone access but without the existing Teams access keep the standalone editor without team selection. Read and edit permissions are unchanged.

For viewers using the new pane, **Members → Teams** links to Workbot settings for the selected audience instead of embedding another editor. Existing `?tab=workbot` links take those viewers to the same audience, preserving the section anchor. The settings route is `/dashboard/workbot-settings` for Everyone and adds `?team=<encoded ID>` for a team. An invalid or inaccessible team link does not open Everyone's editor; the viewer must choose to go there.

Everyone's settings are the defaults. A team change applies only to that team; **Use Everyone's** restores the default. The pane keeps model checks and Workbot health on Everyone. **Work → Workbot**, personal preferences, and **Analytics → Workbot** keep their existing destinations.

![Everyone's Workbot settings in Den](./everyone.png)

![Engineering inherits Workbot settings from Everyone](./engineering.png)

## Try it before widening rollout

1. In a test organization, turn on **Workbot admin pane** under that organization's **Features** in `/admin`. Open **Manage → Workbot settings** and verify it starts on Everyone and stays reachable when Workbot is off.
2. Pick a test team using the keyboard, change a setting, and refresh. Confirm the team selection and setting persist and that Everyone and another team are unchanged. Use **Use Everyone's** and test **Undo**. With an unsaved team name, try switching audiences; a failed save should keep the draft and the original audience.
3. Follow an old Workbot tab link and an existing health link. Try a stale or inaccessible team link and verify there is no editable fallback to Everyone. Check that a read-only viewer cannot save, and that someone without Teams access retains any existing standalone access without seeing a team picker.
4. Ask five admins to find and change a test default for Everyone, then change it for one team and restore it. Aim for at least four to find the pane on their first click and all five to identify the affected audience before saving. Any wrong-audience save blocks rollout.

## Rollout and rollback

Start with an override for our own organization on each deployment. Expand one organization at a time, then use `/admin` → **Features** to enable it for everyone on that deployment. During the rollout, watch feature usage in `/admin` and check for settings load/save failures, broken links or health anchors, and any changes saved to the wrong audience.

Turn it off for one organization to restore that organization's prior settings navigation and editors. Use **Turn off everywhere** to stop the rollout across the deployment, including for organizations with overrides. No redeploy is needed. Turning the feature off does not change saved defaults, team overrides, or Workbot behavior; those settings remain available in the previous editors to the same authorized viewers.
