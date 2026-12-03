# Ended sandbox notice

Members see "This sandbox trial has ended" above chat in OpenWork and at the top of the organization dashboard when a trial expires or a platform admin closes it. Existing conversations and navigation stay accessible. A platform admin can reopen the trial in **Admin → Sandboxes**. An open app refreshes the notice within a minute while in the foreground.

![Ended sandbox notice on the organization dashboard](sandbox-notice.png)

## Email when a trial runs out

When a trial reaches its end date, everyone who joined it gets one email saying the included models have stopped working, with a **Book a call** button. The person who created the sandbox is not emailed.

![Email sent when a sandbox trial runs out](trial-ended-email.png)

- It is sent by the hourly sandbox expiry check, within a day of the trial ending, once per person per ending. A trial that is reopened and runs out again sends it again.
- A sandbox a platform admin closes before its end date sends nothing.
- The button opens `DEN_SANDBOX_BOOKING_URL`. On cloud it defaults to `https://openworklabs.com/enterprise#book`. Without a link the email tells people to ask whoever set up the trial.
- People who unsubscribed from OpenWork reminders are skipped, and the email carries the same unsubscribe link.
- Each send is recorded in the `lifecycle_email` table with kind `sandbox_trial_ended`. A failed send is recorded as `failed` and logged as `sandbox trial ended email failed`; it is not retried.

## Turning it on and off

The `endedSandboxNotice` feature defaults off on cloud and self-hosted deployments. Enable it for a test organization in **Admin → Organizations → the test organization → Features** to try it, or turn it off to remove the notice and stop the email. Turning it off never recalls an email already sent. The feature owner is reachjalil.
