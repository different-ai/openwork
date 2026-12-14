# Ended sandbox notice

Members see "This sandbox trial has ended" above chat in OpenWork and at the top of the organization dashboard when a trial expires or a platform admin closes it. Existing conversations and navigation stay accessible. A platform admin can reopen the trial in **Admin → Sandboxes**. An open app refreshes the notice within a minute while in the foreground.

![Ended sandbox notice on the organization dashboard](sandbox-notice.png)

## Email when a trial runs out

When a trial reaches its end date, current members with verified addresses get one email saying the included models have stopped working, with a **Book a call** button. The person who created the sandbox and setup agents are not emailed.

![Email sent when a sandbox trial runs out](trial-ended-email.png)

- It is sent by the hourly sandbox expiry check, within a day of the sandbox closing at or after expiry, once per person per closure. A trial that is reopened and runs out again sends it again.
- A sandbox a platform admin closes before its end date sends nothing.
- The button opens `DEN_SANDBOX_BOOKING_URL`. On cloud it defaults to `https://openworklabs.com/enterprise#book`. Without a link the email tells people to ask whoever set up the trial.
- The unsubscribe link stops all [lifecycle emails](../lifecycle-emails/README.md#email-preferences), including this notice. Turning off just one topic does not stop this notice.
- Each send is recorded in the `lifecycle_email` table with kind `sandbox_trial_ended`. A failed send is recorded as `failed` and logged as `sandbox trial ended email failed`; it is not retried.

## Availability

The notice and trial-ended email are generally available on OpenWork Cloud and no longer have a Cloud rollout switch. On self-hosted Den, `endedSandboxNotice` is on by default. To hide the notice and stop future trial-ended emails for an organization, turn it off in **Admin → Organizations → the organization → Features**. Existing off settings are respected, and turning it off does not recall emails already sent. The feature owner is reachjalil.
