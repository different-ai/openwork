# Cookie consent on the website (`landingAdConsent`)

- **Feature key:** `landingAdConsent`
- **Deployments:** cloud only, off by default
- **Author:** @benjaminshafii

## What people get

With the feature on, the website (openworklabs.com) asks before it stores
analytics or advertising cookies, and loads the LinkedIn Insight Tag so we can
measure our LinkedIn ads.

- Visitors in the EU, EEA, UK and Switzerland see a small banner first: one
  sentence, a link to the privacy policy, and two equal buttons, "Accept" and
  "Reject". Until they accept, PostHog still counts page views but stores
  nothing on the device (no cookies, no local storage), and the LinkedIn tag
  does not load. "Accept" switches PostHog to normal storage in the same tab
  and loads the tag.
- Visitors elsewhere get PostHog with normal storage and the tag, without a
  banner.
- Everyone sees "Cookie settings" in the site footer. It opens the banner again.
  "Reject" puts PostHog back to storing nothing, removes the PostHog cookies
  and storage keys it had set, and stops the tag from loading on later pages.

One choice covers both. It is kept in a first-party cookie,
`openwork_ad_consent` (`accepted` or `rejected`), for about six months.
Visitors found not to need asking get a second first-party cookie,
`openwork_consent_region=default`, for the same period, so later pages start
PostHog with normal storage and skip the country check.

With the feature off, the website is unchanged: the PostHog script is the same
as before, and there is no banner, footer link, tag or extra request.

## How it works

1. The root layout reads `GET /v1/features` from the Den API (cached for 60
   seconds). When the answer cannot be read, the feature counts as off.
2. With the feature on, the PostHog script picks its storage before it starts:
   a saved "accepted", or `openwork_consent_region=default` without a saved
   "rejected", means `localStorage+cookie` (PostHog's default). Anything else
   means `memory`.
3. Without a saved choice, the page asks `GET /api/ad-consent`, which answers
   whether the visitor's country, from the `x-vercel-ip-country` header, needs
   consent. A missing country, or a failed request, counts as needing consent.
   When it does not, the page saves `openwork_consent_region=default` and
   PostHog switches to normal storage. PostHog moves its data across on that
   switch, so the visit keeps one anonymous id; anonymous page views create no
   person (`person_profiles: 'identified_only'`).
4. That switch would overwrite a PostHog cookie set before the feature was on.
   So on the first switch from memory, the page reads the existing
   `ph_<key>_posthog` id first and resets PostHog to it with
   `reset({ bootstrap: { distinctID } })`, keeping its device id. The first page
   view of that visit still carries the in-memory id. PostHog cookies are only
   removed on an explicit "Reject", so an undecided visitor's older cookie is
   kept until they choose.
5. The tag is the standard LinkedIn Insight Tag for partner id `10519420`
   (`LINKEDIN_PARTNER_ID` in `ee/apps/landing/lib/ad-consent.ts`).

## Turning it off

The banner, the footer link and the tag disappear, and PostHog goes back to
storing cookies for everyone, within about a minute. `/api/ad-consent` answers
404. Saved choices stay in visitors' browsers and are used again if the
feature is turned back on.

The privacy policy describes the behaviour with the feature on, so turn it on
when that policy text goes live.

## What to watch

- PostHog pageviews from Europe keep arriving, but each visit before a choice
  counts as a new anonymous visitor, so unique visitor counts from Europe rise
  and returning-visitor and session-length numbers fall.
- LinkedIn conversions only count visitors who accepted, or who are outside
  Europe.

## Try it

1. Turn on `landingAdConsent` in `/admin`.
2. Open `https://openworklabs.com` from a European connection (or a private
   window where the country is unknown): the banner shows, there is no
   `ph_` cookie and no request to `snap.licdn.com`.
3. Choose "Accept": the banner closes, a `ph_` cookie appears and the tag
   loads. Choose "Cookie settings" in the footer, then "Reject": the `ph_`
   cookie is gone, and after a reload the tag no longer loads.

Locally, start the landing dev server with `VERCEL_ENV=production` (so PostHog
loads) and `DEN_API_URL` pointing at a server that answers `/v1/features` with
`{"features":{"landingAdConsent":true}}`, then run
`pnpm --filter @openwork-ee/landing check:ad-consent-browser` (see the script
for its options). The script answers PostHog's event requests itself, so
nothing reaches PostHog.

## Screenshots

- [Banner on a computer](banner-desktop.png)
- [Banner on a phone](banner-phone.png)
- [After "Accept"](after-accept-desktop.png)
- ["Cookie settings" in the footer](footer-cookie-settings.png)

## Code and tests

- `ee/apps/landing/lib/ad-consent.ts`: countries, stored choice, decision, PostHog storage and the tag.
- `ee/apps/landing/lib/posthog-snippet.ts`: the PostHog script, unchanged when the feature is off.
- `ee/apps/landing/lib/ad-consent.test.mjs`: country and stored choice to banner, tag and PostHog storage.
- `ee/apps/landing/app/api/ad-consent/route.ts`: whether a visitor needs to be asked.
- `ee/apps/landing/components/ad-consent.tsx`: the banner, the tag, PostHog storage and the footer link.
- `ee/apps/landing/scripts/check-ad-consent-browser.mjs`: drives the banner, the tag and PostHog storage in headless Chrome, with the feature on and off.
