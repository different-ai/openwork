# Cookie consent on the website

- **Availability:** GA on the public OpenWork Cloud website
- **Author:** @benjaminshafii

## What people get

The website (openworklabs.com) asks visitors in the EU, EEA, UK and Switzerland
before storing analytics cookies or loading the LinkedIn Insight Tag. A small
banner links to the privacy policy and offers equal "Accept" and "Reject"
buttons. Until visitors accept, PostHog counts page views in memory but stores
nothing on the device, and the LinkedIn tag does not load.

Visitors elsewhere get PostHog with normal storage and the tag, without a
banner. Everyone can reopen the banner from "Cookie settings" in the footer.
"Reject" puts PostHog back to storing nothing, removes its cookies and storage
keys, and stops the tag from loading on later pages.

One choice covers both. It is kept in the first-party `openwork_ad_consent`
cookie (`accepted` or `rejected`) for about six months. Visitors who do not need
prompting get a separate first-party `openwork_consent_region=default` cookie
for the same period, so later pages can skip the country check.

## How it works

1. The PostHog script picks its storage before it starts: saved acceptance, or
   `openwork_consent_region=default` without saved rejection, allows
   `localStorage+cookie`. Otherwise it starts in `memory`.
2. With neither a saved choice nor a cached region, the page asks
   `GET /api/ad-consent`. The route uses the `x-vercel-ip-country` header. A
   missing country or failed request counts as needing consent. If consent is
   not needed, the page saves `openwork_consent_region=default` and switches
   PostHog to normal storage. Without an older saved identity, the switch keeps
   the same anonymous ID. Anonymous page views do not create a person
   (`person_profiles: 'identified_only'`).
3. On a switch from memory, a previous `ph_<key>_posthog` identity, if present,
   is restored with `reset({ bootstrap: { distinctID } })`, keeping its device
   ID. The first page view still carries the in-memory ID. An undecided visitor's
   old PostHog storage is preserved until they choose; explicit rejection
   clears it.
4. The tag is the standard LinkedIn Insight Tag for partner ID `10519420`
   (`LINKEDIN_PARTNER_ID` in `ee/apps/landing/lib/ad-consent.ts`).

## What to watch

- Page views from consent regions still arrive, but before consent each visit
  counts as a new anonymous visitor; returning-visitor and session-length
  metrics are affected.
- LinkedIn conversions count only visitors who accepted or who don't need to
  be prompted and have not rejected.

## Try it

1. Open `https://openworklabs.com` from a connection in a consent region with
   no saved choice: the banner shows, there is no `ph_` cookie and no request
   to `snap.licdn.com`.
2. Choose "Accept": the banner closes, a `ph_` cookie appears and the tag
   loads. Choose "Cookie settings" in the footer, then "Reject": the `ph_`
   cookie is gone, and after a reload the tag no longer loads.

Locally, start the landing dev server with `VERCEL_ENV=production` (so PostHog
loads), then run `pnpm --filter @openwork-ee/landing check:ad-consent-browser`
(see the script for its options). The script intercepts PostHog event requests.

## Screenshots

- [Banner on a computer](banner-desktop.png)
- [Banner on a phone](banner-phone.png)
- [After "Accept"](after-accept-desktop.png)
- ["Cookie settings" in the footer](footer-cookie-settings.png)

## Code and tests

- `ee/apps/landing/lib/ad-consent.ts`: countries, stored choices, consent decisions, PostHog storage and the tag.
- `ee/apps/landing/lib/posthog-snippet.ts`: the PostHog initialization script.
- `ee/apps/landing/lib/ad-consent.test.mjs`: consent decisions, stored choices and PostHog persistence.
- `ee/apps/landing/app/api/ad-consent/route.ts`: whether a visitor needs to be asked.
- `ee/apps/landing/components/ad-consent.tsx`: the banner, tag, PostHog storage and footer link.
- `ee/apps/landing/scripts/check-ad-consent-browser.mjs`: headless Chrome coverage for the banner, tag and PostHog storage.
