# Look up a user's activity in PostHog

Platform admins can go from a person's email to their product activity in PostHog.

## Steps

1. Open Den admin and go to Users (`/admin/users`).
2. Search by email.
3. Expand the user. The first result is already expanded.
4. Select "View activity in PostHog". It opens in a new tab.

You need access to the OpenWork PostHog project. The link names the project the web app reports to, so it opens the right project whichever one you last used.

The link is shown only where the web app has a PostHog key, which is the hosted app at `app.openworklabs.com`. Previews, local builds and self-hosted installs do not show it.

## What you see

Everything is keyed by the OpenWork user id. That id is the PostHog person id.

- Web app pages the person opened while signed in.
- Sign-up and sign-in steps from the browser where they signed in.
- Server events about that person, such as an invite sent or a connector added.
- Desktop activity from an install where they have signed in.

Email and name are never sent to PostHog. The web app removes them, and the query string of every URL, before an event leaves the browser (`ee/apps/den-web/posthog-privacy.ts`). To go from a PostHog person back to an email, search Den admin Users for the user id.

## What you do not see

- Website visits before sign-up. Analytics on `openworklabs.com` is anonymous and is not linked to the account, as the privacy policy states. The website and the web app keep separate anonymous ids.
- Desktop activity from an install where they never signed in.
- Anything from OpenWork Enterprise desktop builds or self-hosted installs without a PostHog key. They send nothing.

## How the link is built

`posthogPersonUrl` in `ee/apps/den-web/posthog-ui.ts` returns `<PostHog site>/project/<project key>/person/<user id>`. The PostHog site is `eu.posthog.com` when `NEXT_PUBLIC_POSTHOG_HOST` is the EU ingestion host, otherwise `us.posthog.com`. The project key is `NEXT_PUBLIC_POSTHOG_KEY`, the public key already in the web app bundle. Without a key the function returns nothing and the admin page renders no link.
