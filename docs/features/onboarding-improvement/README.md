# Onboarding improvement

`onboardingImprovement` is included on Cloud and opt-in on self-hosted deployments. Owner: benjaminshafii. This one switch enables the full experience, including the existing personal and organization picker. Turning it off preserves any separate rollout of that picker. Permissions, plan limits and connector grants still apply.

In a signed-in workspace, New session opens the connector catalog and skill editor directly from the default suggestions. Organization prompts take precedence. In Automations, desktop tasks stay in a collapsed group. Search and Archived show results directly. Only a matching local workspace and thread ID from a run receipt can remove an automated session from the sidebar. The task and run history stay available in Automations.

In Library, use **Add connector** beside the search field and category filters. The adjacent menu contains skills, plugins and refresh. An empty Library uses the same catalog. Members can request apps they cannot add. **Send request** delivers the app name and requester to **Den → Connectors → Access requests**. Admins with both view and manage permissions can approve or decline. Approval records a decision, not a grant: the admin still finishes setup and shares the connector, and members sign in where required. The member sees Requested, Approved or Declined in Library. Older deployments without this API fall back to a copyable message.

![Request awaiting an admin decision](member-request.png)

Signed out in the desktop app, **Add connector** lists the built-in connectors and Custom connector, then asks where to use it. **Access everywhere** signs in to OpenWork and returns to setting up the same connector. **Just on this computer** needs no account. People who are signed in, on the web or on a managed deployment go straight to the account catalog.

![Choose where a connector works](connector-destination.png)

After signing in, OpenWork offers once to add local connectors to the personal account. Only connectors whose address matches a published one can be selected. Local commands, keys and unknown addresses stay on this computer. The local copy is kept, nothing is shared, and no key is sent. **Not now** closes the offer.

![Optional review after signing in](connector-review.png)

After a verified connection, New session offers up to two relevant tasks, prioritizing the newly connected app. When Artifacts is available, try a Notion outreach tracker, Linear issue list, Slack follow-ups or GitHub review queue. These drafts ask for fresh data on open or refresh. No source content is read to generate a suggestion. Other apps and deployments without Artifacts keep their ordinary questions. Organization prompts take precedence.

OpenWork only prefills an empty draft. It does not send anything, replace a draft or navigate back after the person leaves.

![New session before and after the simpler composer](new-session-before-after.png)

![Notion outreach artifact draft after connecting](connected-question.png)

After the first answer, Get set up counts only relevant steps, including inviting a teammate only when permitted. Artifacts and Automations are optional links. Tables stay in chat without extra snapshot actions. Existing device-local snapshots remain available in Artifacts under the original account, organization and workspace.

![Answer and optional setup](first-answer.png)

The connector request API requires the additive 0257 connector access request table. Apply the normal migration before enabling the API. Turning off the feature hides new flows without deleting saved snapshots or request decisions.

Google Workspace and Microsoft 365 use the organization setup flow. Search also matches Office 365, Gmail, Drive and Outlook. Back preserves the catalog query. Setup details describe the prerequisite and expected time before authorization starts.

![Original Library with the switch off](library-off.png)

![Library actions and connector suggestions with the switch on](library-connectors.png)

![Connector discovery in the desktop app](connector-discovery.png)

![Slack search in Desktop](connector-search.png)

The list shows the schedule, next run and latest outcome. Tasks that need attention appear first. A task opens to its instructions, schedule and run history. Expand a run for the full receipt and steps, or open More settings for its model, time limit and revision. The existing actions and approvals use the same service calls.

![Desktop automations in the real development app](automations.png)

![Automation detail with results](automation-detail.png)

In Den, open AI Gateway > AI Providers > Manage access. Turn off Everyone, then add a team or a person. The editor counts each current member once, even if granted access in multiple ways. The Model settings link opens Settings > General > Models. Settings shows one topic at a time: Organization, Models, Automations, Computers or Advanced. Smaller screens use a section picker. Owner controls are collapsed under Advanced. Personal keys, local models and free Auto are separate controls next to the default model. The menu offers Everyone, Owners and admins, or No one. Each change saves with Undo. Model settings do not grant access to a shared provider.

In chat, start a draft and open the model picker. Saving a provider for yourself or an organization audience that includes you returns to the picker. Cancel returns to chat. Neither action sends the draft. The example uses a local test provider, not a paid inference call.

![Unsent draft and model picker after saving](provider-return.png)

![Model settings in local Den](model-settings.png)

![Team audience before saving in local Den](manage-access.png)

On self-hosted installations, turn the feature off to restore the original flat list, starter suggestions and provider settings. Rollback does not require dropping the request table.
