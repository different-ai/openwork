# Emailed download link for phone visitors (`landingDownloadLinkEmail`)

- **Feature key:** `landingDownloadLinkEmail`
- **Deployments:** cloud only, off by default
- **Author:** @benjaminshafii

## What people get

OpenWork is a desktop app, so a person who opens the website on a phone cannot
install it there. With the feature on, the homepage and the Claude Cowork
alternative page show phone visitors an email field in place of the download
button. They enter their address and receive one email with the download link,
to open once they are at a computer. "Open in browser instead" stays available
under the field.

Visitors on a computer see the same download button as before.

## How it works

1. The landing site reads `GET /v1/features` from the Den API (cached for 60
   seconds). When the answer cannot be read, the form stays hidden.
2. The form posts to the landing route `/api/download-link`, which applies the
   same checks as the other landing forms: trusted origin, rate limit, bot
   protection and the anti-spam fields.
3. That route calls `POST /v1/download-link` on the Den API, which sends the
   email. The address is used for that one email and is not stored or added to
   a mailing list.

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

## Turning it off

The form disappears within a minute and phone visitors get the "Open in
browser" button again. `POST /v1/download-link` answers 404. Links already
emailed keep working, since they point at the public download page.

## Try it

1. Turn on `landingDownloadLinkEmail` in `/admin`.
2. Open `https://openworklabs.com` on a phone. Enter your address and tap
   "Email me the link".
3. Open the email on a computer and follow the link to the download page.

## Screenshots

- [Homepage on a phone](home-phone-form.png)
- [Homepage on a phone after the link is sent](home-phone-sent.png)
- [Claude Cowork alternative page on a phone](cowork-phone-form.png)
- [Claude Cowork alternative page on a computer, unchanged button](cowork-desktop.png)
- [Bring OpenWork to your team, on a computer](bring-to-your-team-desktop.png)
- [Bring OpenWork to your team, on a phone](bring-to-your-team-phone.png)

## Code and tests

- `ee/apps/den-api/src/routes/download-link/index.ts`: the email route and its limits.
- `ee/apps/den-api/test/api/download-link.api.test.ts`: feature off, sending,
  campaign values, refused input and limits.
- `ee/apps/landing/app/api/download-link/route.ts`: the form's route.
- `ee/apps/landing/components/download-link-email-form.tsx`: the form.
- `ee/apps/landing/scripts/check-download-link-browser.mjs`: drives the form on
  a phone and a computer against a local Den and reads the email that was sent.
