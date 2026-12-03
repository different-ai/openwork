# Cookie consent and LinkedIn ad measurement on the website (`landingAdConsent`)

- **Feature key:** `landingAdConsent`
- **Deployments:** cloud only, off by default
- **Author:** @benjaminshafii

## What people get

With the feature on, the website (openworklabs.com) loads the LinkedIn Insight
Tag so we can measure our LinkedIn ads.

- Visitors in the EU, EEA, UK and Switzerland see a small banner first: one
  sentence, a link to the privacy policy, and two equal buttons, "Accept" and
  "Reject". The tag loads only after "Accept".
- Visitors elsewhere get the tag without a banner.
- Everyone sees "Cookie settings" in the site footer. It opens the banner again
  so they can change their choice. After "Reject", the tag no longer loads on
  later page loads.

The choice is kept in a first-party cookie, `openwork_ad_consent`
(`accepted` or `rejected`), for about six months.

With the feature off, the website is unchanged: no banner, no footer link, no
tag, and no extra request.

PostHog is not affected by this feature and loads as before.

## How it works

1. The root layout reads `GET /v1/features` from the Den API (cached for 60
   seconds). When the answer cannot be read, the feature counts as off.
2. In the browser, a stored choice decides right away. Without one, the page
   asks `GET /api/ad-consent`, which answers whether the visitor's country,
   from the `x-vercel-ip-country` header, needs consent. A missing country, or
   a failed request, counts as needing consent.
3. The tag is the standard LinkedIn Insight Tag for partner id `10519420`
   (`LINKEDIN_PARTNER_ID` in `ee/apps/landing/lib/ad-consent.ts`).

## Turning it off

The banner, the footer link and the tag disappear within about a minute.
`/api/ad-consent` answers 404. Stored choices stay in visitors' browsers and
are used again if the feature is turned back on.

## Try it

1. Turn on `landingAdConsent` in `/admin`.
2. Open `https://openworklabs.com` from a European connection (or any private
   window where the country is unknown): the banner shows and no request goes
   to `snap.licdn.com`.
3. Choose "Accept": the banner closes and the tag loads. Choose "Cookie
   settings" in the footer, then "Reject", and reload: the tag no longer loads.

Locally, point `DEN_API_URL` at a server that answers `/v1/features` with
`{"features":{"landingAdConsent":true}}` and run
`pnpm --filter @openwork-ee/landing check:ad-consent-browser` against the dev
server (see the script for its options).

## Screenshots

- [Banner on a computer](banner-desktop.png)
- [Banner on a phone](banner-phone.png)
- [After "Accept"](after-accept-desktop.png)
- ["Cookie settings" in the footer](footer-cookie-settings.png)

## Code and tests

- `ee/apps/landing/lib/ad-consent.ts`: countries, stored choice, decision and the tag.
- `ee/apps/landing/lib/ad-consent.test.mjs`: country and stored choice to banner and tag.
- `ee/apps/landing/app/api/ad-consent/route.ts`: whether a visitor needs to be asked.
- `ee/apps/landing/components/ad-consent.tsx`: the banner, the tag and the footer link.
- `ee/apps/landing/scripts/check-ad-consent-browser.mjs`: drives the banner in headless Chrome, with the feature on and off.
