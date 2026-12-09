# Lifecycle emails

Den sends these emails on a schedule, when the recipient still meets the rule in the table. Sign-in emails and invitations are separate.

## What Den sends

| Email and ledger kind | Who gets it | When it sends and can repeat | Topic | Feature flag |
| --- | --- | --- | --- | --- |
| Claim reminder (`claim_reminder`) | The owner address supplied when the workspace was set up; it may not have an OpenWork account yet. | The workspace is still provisional and unclaimed, was set up at least 20 hours ago, and has at least 3 hours left before expiry; once per workspace setup. | None; respects the all-email opt-out. | None; runs with the main sweep. |
| Bring your team (`team_nudge`) | An owner whose organization has no other active or previously joined human member. | The organization is 4–14 days old, has no provisional workspace or invitation records, and its owner recorded an app task since joining and at least 3 days ago; once per organization. | `onboarding` | None: on wherever lifecycle emails are enabled, self-hosted included |
| Trial ended (`sandbox_trial_ended`) | Joined members of the sandbox, except the person who created it. | The sandbox closed at or after its expiry time and no more than 24 hours ago; once per person per closure, so a reopened trial can send again when it expires. | None; respects the all-email opt-out. | `endedSandboxNotice` (separate hourly sandbox check) |
| First task (`onboarding_first_task`) | A new user with an active membership; the oldest active, joined membership controls the flag. | The account is 1 hour to 7 days old and has no recorded app task since joining any organization; once per user. | `onboarding` | `onboardingEmails` |
| Connect an app (`onboarding_connect`) | A user with an active membership; the oldest active, joined membership controls the flag. | The user signed up within 30 days, recorded an app task in an active membership at least 24 hours ago, and has not finished setting up a connector or signing into a third-party MCP client; once per user. | `onboarding` | `onboardingEmails` |
| Team plan (`onboarding_upgrade`) | An owner of a free organization. | The organization is 7–60 days old, is not a sandbox, has a free plan and no active, trialing, past-due, unpaid, or paused subscription, and at least 2 current human members recorded app tasks in the last 14 days after joining; once per organization. | `onboarding` | `onboardingEmails` |
| Auto allowance warning (`auto_allowance_warning`) | A member using the built-in free model, Auto. | The member has signed-in Auto usage this week and has used at least 80%, but less than 100%, of their personal weekly allowance; once per user per week, which resets Monday at 00:00 UTC. | `usage_alerts` | `usageAlertEmails` |
| AI Gateway limit warning (`gateway_limit_warning`) | The member whose spend counts against the limit, not their admin. | The member had positive-cost organization-provider traffic in the last 24 hours and has used at least 80%, but less than 100%, of an effective daily, weekly, or monthly limit; once per user, organization, provider scope, and limit period, and at most once per user across all organizations and providers in each fixed 48-hour slot. | `usage_alerts` | `usageAlertEmails` |
| AI Gateway spend spike (`usage_spike`) | Owners, admins, and super-admins who can view AI Gateway usage and providers, after onboarding. | Across completed UTC hours, the organization's estimated Gateway spend was at least $20 in the latest 24 hours and at least 3 times its daily average over the preceding 7 days, with spend on at least 3 of those baseline days; at most once per organization and user per UTC date, with a 3-day cooldown per address per organization. | `usage_alerts` | `usageAlertEmails` |
| Share a connector (`habit_nudge`) | An organization owner whose account is at least 14 days old. | In the last 3 days, at least 3 distinct current members each added and successfully signed in to their own OAuth connector at the same exact URL through Workbot, with no shared connector at that URL in the organization; once per owner across all their organizations. | `onboarding` | `usageAlertEmails` |
| Feature recap (`feature_recap`) | Owners, admins, and super-admins whose accounts are at least 14 days old and who can view the relevant usage data. | A recap is queued in code and the organization recorded qualifying activity for that feature since 00:00 UTC 29 days ago (today plus 29 prior UTC dates); once per recap slug per user, not per organization. | `product_updates` | `featureRecapEmails` |

An app task means a recorded `task.started`, `task.completed`, or `task.failed` event from the app with a session ID. The three emails behind `onboardingEmails` and the team nudge skip people who already belong to a sandbox, an Enterprise workspace, or a workspace where they have an active SSO or SCIM identity. These workspaces have their own onboarding. If a later step has already been sent or reserved, Den skips the connect tip for that recipient in that workspace, and skips the team nudge for any workspace with a Team plan email already sent or reserved.

## Rules for sending

- **Addresses:** Den sends to verified user addresses and skips removed members and setup agents. The claim reminder is the exception: it uses the address supplied at workspace setup.
- **Two-day cap:** Most campaigns skip an address if a lifecycle email was sent to it or is already being sent within the lookback. The claim reminder, trial-ended notice, Auto allowance warning, and AI Gateway limit warning bypass this check, but can still hold back a later email. When several emails are due, the sweep runs claim first, then the two limit warnings, spend spike, first task, connect, team, upgrade, share a connector, and recap, so an earlier onboarding step is never displaced by a later one. Trial-ended notices run separately.
- **14-day onboarding window:** The spend spike, share-a-connector nudge, and recap wait until the account is at least 14 days old. The two limit warnings, the three onboarding steps, and the older claim, team, and trial emails don't wait for that window to end. Their own timing rules still apply.
- **One attempt per ledger key:** Den reserves the `(kind, subject_key)` in `lifecycle_email` before sending. The key identifies the user, organization, or setup and, for emails that can repeat, the relevant period, closure, or recap. Den records a successful send as `sent` and a send error as `failed` with its error. Neither is retried for the same key. A reservation still marked `sending` also blocks a repeat for that key. Skipping a recipient because of the cap or onboarding does not spend their send; they can still qualify on a later sweep if they are in the campaign's window.

## Email preferences

Preferences apply to the email address across organizations. The three topics are **Getting-started tips** (`onboarding`), **Usage and limit alerts** (`usage_alerts`), and **Product updates** (`product_updates`). Each new email's footer link opts out of its own topic. The link is signed and works without signing in. Mail clients can also use the one-click unsubscribe headers.

The confirmation page links to **Manage email preferences** (`/v1/email/preferences`). There, recipients can turn topics on or off, stop all lifecycle emails, or resubscribe to restore their previous topic settings. Invitations and sign-in emails still arrive.

New copies of **Bring your team** opt out of getting-started tips. Copies sent with the old link (no `topic` in the URL) still opt out of all lifecycle emails. **Trial ended** still uses the all-email link. **Claim reminder** has no unsubscribe link but respects an existing all-email opt-out.

## Turning it on and off

Set `LIFECYCLE_EMAILS_ENABLED=1` on Den API to start the main sweep. It runs at startup and every 15 minutes by default (`LIFECYCLE_EMAILS_INTERVAL_MS=900000`). It needs `EMAIL_FROM` and a configured Resend or SMTP transport, or a local API running in dev mode. The main sweep runs up to 25 sends per new campaign. Unset `LIFECYCLE_EMAILS_ENABLED` to stop that sweep, including the claim and team emails. It does not stop the hourly sandbox expiry check. Turn off `endedSandboxNotice` for an organization to stop its trial-ended mail and hide its notice.

The new flags (`onboardingEmails`, `usageAlertEmails`, `featureRecapEmails`) are cloud-only and default off. The Auto warning also needs Auto enabled with a positive allowance. The AI Gateway limit, spend spike, and the AI Gateway recap need AI Gateway enabled; the MCP Gateway recap does not. Turning a flag off stops its future sends without clearing the ledger or recalling mail. For a pilot, leave the global default off and set an override in **Admin → Organizations → the test organization → Features**.

1. **One internal organization.** Enable one flag at a time. Trigger a known case and check the actual inbox: the right recipient, the right organization and figures, working links, and no second copy on the next sweep. Try a topic opt-out and verify it suppresses the next eligible message. Test a recap locally first; a flag alone won't queue one.
2. **A few organizations.** Add per-organization overrides. Watch sent, failed, and opt-out counts and compare the logs with expected volume. Check that opting out of one topic doesn't suppress another and that capped sends don't repeat.
3. **Everyone.** When the pilot results look right, enable the flag in **Admin → Features**. Watch the same counts after rollout. Turn that flag off if the audience, volume, or failure count looks wrong.

## Checking delivery

Use `den_lifecycle_emails` on the Den admin MCP server (`/mcp/admin`). It's read-only, requires a platform admin, and takes no arguments. It returns rolling **7-day and 30-day** counts of `sent` (by send time) and `failed` (by reservation time), plus current opt-out rows recorded during each window. Opt-out counts are per scope, not unique people across scopes. The report does not list recipients, opens, clicks, or skipped candidates. `sent` means the send call succeeded, not that the email reached the inbox.

For claim, team, first task, connect, and upgrade, the report also counts an observed action within 7 days after sending: a claim; an invitation or second member; a first app task; a connector setup or third-party MCP authorization; or an active paid plan, respectively. `awaitingFullWindow` counts all sends less than 7 days old, even ones where the action already happened. These counts don't show that an email caused the action.

Search Den API logs for `lifecycle emails sent` for non-empty main sweeps and `lifecycle email failed` for an individual send failure (including `team_nudge`). Claim and sandbox send failures log `claim reminder failed` and `sandbox trial ended email failed`. A run that throws logs `lifecycle campaign failed`, `claim reminder sweep failed`, `team nudge sweep failed`, or `sandbox trial ended emails failed`; an unhandled main sweep error logs `lifecycle email sweep failed`. If nothing runs, look for `lifecycle emails enabled but email delivery is not configured; skipping`. The email sender logs `sending email`, `email sent`, and `email failed` by template, including trial-ended messages.

### Preview locally

- **From a campaign run:** Set `OPENWORK_DEV_MODE=1` on a local Den API and leave SMTP and Resend unset so it doesn't send real mail. Trigger the campaign with a local fixture. `GET /v1/dev/emails` lists recent outbox entries; open `/v1/dev/emails/last` to see the most recent HTML. Use these routes without `?template=` for lifecycle messages: the HTTP filter doesn't recognize their template names. API tests can use `listDevEmails(template)` and `getLastDevEmail(template)` directly.
- **From a template:** `pnpm --dir packages/email dev` opens the React Email previews under `packages/email/emails/`, including the three older lifecycle emails. For a new template, render it with fictional props and open the resulting HTML in a browser. The registered names and prop types are in `packages/email/src/templates/index.ts`.

```sh
pnpm --dir ee/apps/den-api exec tsx -e '
  import { renderEmailHtml } from "../../../packages/email/src/render-email.ts";
  void renderEmailHtml("onboardingFirstTask", {
    unsubscribeLink: "https://example.com/unsubscribe",
  }).then(html => process.stdout.write(html));
' > /tmp/openwork-first-task.html
```

<details>
<summary>Rendered examples of the eight new emails</summary>

These come from the email templates with fictional data. The recap is an example, not a queued announcement.

![First-task email](onboarding-first-task.png)
![Connect an app email](onboarding-connect.png)
![Team plan email for Acme Corp](onboarding-upgrade.png)
![Auto allowance warning](auto-allowance-warning.png)
![AI Gateway limit warning for Acme Corp](gateway-limit-warning.png)
![AI Gateway spend spike for Acme Corp](usage-spike.png)
![Share a connector email for Acme Corp](habit-nudge.png)
![Feature recap for Acme Corp](feature-recap.png)

</details>

## Queue a feature recap

Add a definition to `DEPLOYMENT_RECAP_QUEUE` in `ee/apps/den-api/src/lifecycle-emails/campaigns/feature-recap.ts`. For example, when AI Gateway leaves beta:

```ts
{
  slug: "ai-gateway-ga",
  metric: "ai_gateway",
  whatChanges: "AI Gateway is now generally available. You can set spending limits and review model usage in one place.",
}
```

Deploy Den API and enable `featureRecapEmails` for the intended organizations. The next sweeps pick up eligible people. Use a unique lowercase slug of up to 80 characters (letters, digits, and hyphens) and verified copy of up to 300 characters. The metric supplies the feature name, subject, and docs link. `ai_gateway` counts successful organization-provider model requests (not passthrough) and requires AI Gateway usage access; `mcp_gateway` counts calls to connector tools and requires usage analytics access. Stats come from the recipient's organization, not from totals across customers. An MCP recap shows counts but not private connector names. Keep the slug stable if you edit the wording: changing it makes the message eligible again. The list starts empty. Remove the entry and deploy to retire it; while it stays queued, people who become eligible later can get it. There is no send button or scheduled end date in Admin.

## Add a campaign

In `ee/apps/den-api/src/lifecycle-emails/`, add a ledger kind in `policy.ts`, implement `LifecycleCampaign` in `campaigns/`, and register it in `campaigns/index.ts`. `run({ now, budget })` finds verified, eligible recipients in a bounded query, uses `deliverLifecycleEmail` for the shared checks and reservation, and returns the number sent, up to `budget`. Use a stable `subjectKey` per send and pass the unsubscribe link and headers through to `sendEmail`. Register the template and subject in `packages/email/src/templates/index.ts`. Copy `ee/apps/den-api/test/api/lifecycle-onboarding-first-task.api.test.ts` for a fixed-time test of eligibility, flag off, opt-out, and no repeat.

## Limits to know

- A third-party MCP sign-in is evidence of OAuth authorization, not evidence the client called a tool. Recap tool counts come from separate recorded connector activity.
- The connector nudge looks for successful Workbot sign-ins to separately added personal connectors at the exact same URL. It does not try to match equivalent URLs or reveal private connector names. There is no nudge about inviting people one at a time: invitation records don't distinguish dashboard invites from CLI invites.
- Spend spike compares full UTC hours, not the current partial hour. Its baseline averages all 7 days, including days with no spend. The email lists up to 3 models with the largest increases.
- A claim or reminder may be skipped if it is no longer due by the time the sweep reaches it. The sweeps do not maintain a queue of everyone who once matched a campaign.
