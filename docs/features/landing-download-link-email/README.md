# Emailed download link for phone visitors

- **Availability:** GA on the public OpenWork Cloud website; the public email route is not available on self-hosted Den
- **Author:** @benjaminshafii

## What people get

OpenWork is a desktop app, so a person who opens the website on a phone cannot
install it there. The homepage and the Claude Cowork, Claude Desktop and
open-source Claude alternative pages show phone visitors an email field in
place of the download button. Visitors can send themselves a link to open on a
computer, or choose "Open in browser instead" under the field.

Visitors on a computer still see the download button.

## How it works

1. The form posts to the landing route `/api/download-link`, which applies the
   same checks as other landing forms: trusted origin, rate limit, bot
   protection and anti-spam fields.
2. That route calls `POST /v1/download-link` on the Den API. OpenWork Cloud
   sends the email; self-hosted deployments respond with 404. The address is
   used for that one email and is not added to a mailing list.

The emailed link is `https://openworklabs.com/download`. When the visitor
arrived from a campaign, the link keeps that campaign's `utm_*` values, so a
download on the computer is counted for the ad that was clicked on the phone.
Otherwise it carries `utm_source=openwork&utm_medium=email&utm_campaign=download-link`.
Every emailed link ends with `ref=emailed-link`.

## Limits

- One address receives at most 3 emails a day.
- One caller can request 30 an hour, and the whole deployment 300 an hour.
- The email content is fixed. A caller chooses the address and the campaign
  values only, and campaign values are limited to plain words.

## Try it

1. Open `https://openworklabs.com` on a phone. Enter your address and tap
   "Email me the link".
2. Open the email on a computer and follow the link to the download page.

For a local browser check, point the landing dev server's `DEN_API_URL` at a
local development Den with `DEN_DEPLOYMENT=cloud` and run
`pnpm --filter @openwork-ee/landing check:download-link-browser` (see the script
for its options).

## Screenshots

- [Homepage on a phone](home-phone-form.png)
- [Homepage on a phone after the link is sent](home-phone-sent.png)
- [Claude Cowork alternative page on a phone](cowork-phone-form.png)
- [Claude Cowork alternative page on a computer, unchanged button](cowork-desktop.png)
- [Bring OpenWork to your team, on a computer](bring-to-your-team-desktop.png)
- [Bring OpenWork to your team, on a phone](bring-to-your-team-phone.png)

## Code and tests

- `ee/apps/den-api/src/routes/download-link/index.ts`: the cloud-only email route and its limits.
- `ee/apps/den-api/test/api/download-link.api.test.ts`: sending, campaign values, refused input and limits.
- `ee/apps/den-api/test/api/download-link-self-hosted.api.test.ts`: no public email on self-hosted Den.
- `ee/apps/landing/app/api/download-link/route.ts`: the form's route.
- `ee/apps/landing/components/download-link-email-form.tsx`: the form.
- `ee/apps/landing/scripts/check-download-link-browser.mjs`: drives the form on a phone and a computer against local Den and reads the captured email.
