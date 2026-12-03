# Website visits linked to the account

When someone clicks from `openworklabs.com` into the web app and signs in, their earlier website visits from that browser are attached to their account in PostHog. Their PostHog person then shows the whole path: the pages they read, what they clicked, sign-up, and what they did after.

## How it works

1. The website adds `ow_vid` to links that go to `app.openworklabs.com`. It carries the website's anonymous PostHog id (`ee/apps/landing/lib/attribution.ts`).
2. The web app stores it for the browser session as `landing_visitor_id` and attaches it to the four sign-up events (`ee/apps/den-web/app/(den)/_lib/acquisition.ts`).
3. Once the person is signed in, the web app asks PostHog to merge that anonymous id into their OpenWork user id, once per browser session (`linkLandingVisitor` in `ee/apps/den-web/app/(den)/_lib/den-flow.ts`).

No cookie is added, and email and name are still never sent to PostHog. The query string, including `ow_vid`, is removed from every URL before an event leaves the browser.

## Limits

- Only people who click through from the website to the web app in the same browser session are linked. Someone who downloads the desktop app from the website is not.
- Nothing is linked retroactively. Sign-ups from before this shipped keep their website history separate.
- It runs on any sign-in after a click-through, not only on sign-up.
- On a shared browser the website id stays with the first account it was merged into. PostHog refuses the second merge and logs an ingestion warning.
- A person who opted out of analytics is not linked.
- The website id is only added to the link while PostHog may store data (`linkableVisitorId` in `ee/apps/landing/lib/attribution.ts`). With `landingAdConsent` on, a visitor in the EU, EEA, UK or Switzerland who has not accepted analytics cookies runs PostHog memory-only, so their visits are never linked.

## Privacy policy

`ee/apps/landing/app/privacy/privacy-policy.md` says website usage data is anonymous unless the visitor goes on to sign in. Change the two together.
