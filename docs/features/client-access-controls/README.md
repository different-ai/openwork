# Client access controls (`clientAccessControls`)

- **Feature key:** `clientAccessControls`
- **Deployments:** cloud only, off by default
- **Author:** @benjaminshafii

## What people get

When an app asks to connect to a workspace, the member chooses which of the
requested permissions it gets, instead of approving all of them or none.

![Consent screen with the feature on: tools and staying connected turned off](consent-choices.png)

- **Choose what the app can do.** One checkbox for each permission the app
  asked for. Everything starts checked, so approving without touching anything
  grants what the app asked for, as before.
- **Tools need reading.** Turning off "Find and read what is in this
  workspace" also turns off and locks "Use your connected tools", with the
  reason under it. OpenWork does not check the read permission on search or
  skill listing, so tools without reading would look narrower and not be.

  ![Reading turned off locks tools](consent-reading-off.png)

- **Staying connected is a real choice.** Without it the app gets no refresh
  token, and the line under the choices says it will ask to sign in again.
- **Narrowing an app that is already connected ends its earlier access.**
  Before approving a narrower choice, the page disconnects that app's earlier
  approval for the workspace if it held a permission the new one leaves out.
  Its old access and refresh tokens stop working at once. If that fails, the
  page says so and authorizes nothing.

With the feature off the screen lists the requested permissions with nothing
to choose, as it always has:

![Consent screen with the feature off](consent-off.png)

## Who it applies to

A signed-in member, for the workspace they are connecting the app to, when the
feature is on for them there (organization or member override in `/admin`).
It applies to any app that registers with OpenWork or uses a client metadata
URL. It does not apply to:

- OpenWork's own apps (the desktop app, Workbot, headless runs).
- Personal Agents admitted with `DEN_POPPY_CLIENT_IDS`. They keep the
  per-permission consent their protocol requires
  (`docs/features/poppy-discovery/README.md`), unchanged.
- A workspace created or joined from an invitation on the consent screen
  itself. The app gets what it asked for, as before.

## How it works

No new permission system. The choices are the OAuth scopes OpenWork already
enforces (`mcp:read`, `mcp:write`, `offline_access`, identity).

- `GET /v1/oauth/consent-profile` takes an optional `organization_id`. For a
  signed-in member of that organization with the feature on it answers
  `{ partialScopes: true, accessControls: true }`. Every other caller gets the
  answer they got before, byte for byte
  (`ee/apps/den-api/src/routes/auth/consent-profile.ts`).
- The consent pages (`ee/apps/den-web/app/mcp/`) post the checked scopes to
  the existing consent endpoint, which already refuses anything the app did
  not ask for. The approved scopes become the stored grant, the token's
  `scope`, and the ceiling for every refresh.
- A member who narrows a choice is counted as using the feature
  (`POST /v1/org/feature-usage`), so `/admin` › organization › Features shows
  who uses it.

## Try it

1. Run Den as cloud (`DEN_DEPLOYMENT=cloud`) and turn **Client access
   controls** on for your organization in `/admin`.
2. Connect any MCP client to the workspace, or open an authorization URL for a
   registered client with `prompt=consent`.
3. Turn off "Use your connected tools" and authorize. The app can search and
   read; a tool call answers `insufficient_mcp_scope`. **Connected apps** in
   the dashboard shows the narrower grant.

## Turning it off

Safe at any moment. The next consent screen lists permissions without
choices. Nothing is widened: grants and tokens approved with fewer permissions
keep exactly those permissions, and an app that later asks for more is sent
back to the consent screen.

## Proof

- `ee/apps/den-api/test/api/client-access-controls.api.test.ts`: who is
  offered choices; a narrowed approval bounds the token, its refreshes, the
  stored grant and the next sign-in; no refresh token without staying
  connected; tools without reading is not narrower; narrowing after
  disconnecting ends the earlier tokens.
- `ee/apps/den-web/app/mcp/consent-scope-choices.test.ts`: the choices, the
  tools-need-reading rule, and that none of it applies without the feature.
- The screenshots above are the real consent screen on a local cloud Den,
  with a registered test client. In that run the narrowed token read the
  workspace, was refused a tool call, and the app's earlier full-access tokens
  answered `mcp_grant_revoked` and `invalid_grant`.

## Known limits

- An app that is already connected is only shown the consent screen again
  when it asks for more than it has or sends `prompt=consent`. To narrow it
  sooner, disconnect it in **Connected apps** and connect it again.
- Ending earlier access happens in the browser before the approval is posted.
  The server does not yet bound a token by the app's current grant when it
  checks it; doing that would also allow editing a connected app's permissions
  from **Connected apps**.
- A narrowed app still sees every tool in its tool list; calls outside its
  permissions are refused.
- Only the permissions an app asks for can be turned off. Limits per
  connector or per tool are not part of this feature.

## What to watch

- `oauth.consent_profile.read` volume: every consent screen for an app that is
  not OpenWork's own now makes one lookup once a workspace is chosen.
- `insufficient_mcp_scope` answers on `/mcp/agent` rising for one app means
  its member narrowed it and the app does not handle a narrower grant.
- Disconnects recorded just before a consent for the same app and member are
  this feature ending an earlier wider approval.
