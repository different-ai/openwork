# Personal Agent Protocol discovery

`poppyDiscovery` · cloud only · off by default · author: @benjaminshafii

Personal agents can find OpenWork's MCP endpoint, its OAuth issuer, and the permissions they can request. Everyone gets the same public documents. Discovery does not grant access or change how people sign in.

**Keep this flag off in production.** Publishing `poppy.json` without `auth.disabled` tells Personal Agents that sign-in is offered. Sign-in for admitted Personal Agents is built and proved locally, not yet on a staging deployment. Do not turn the flag on in production until the items under "Before turning the flag on" are done, or a discovery-only rollout is explicitly approved.

## Try it locally

1. Set `DEN_POPPY_ORGANIZATION_DOMAIN` on den-api to a lowercase domain such as `company.example.com` (no scheme or path). Leave it unset to publish nothing. `DEN_POPPY_ORGANIZATION_NAME` defaults to `OpenWork`. Set `DEN_POPPY_ORGANIZATION_LOGO_URI` to a public HTTPS image URL to include a logo.
2. Restart your local cloud-mode den-api. In `/admin` → Features, turn on `poppyDiscovery` **for everyone**. An organization override does not publish public documents.
3. On your local API, open `/.well-known/poppy.json` and `/.well-known/poppy/oauth-protected-resource`. Check the organization details and issuer. Open `/.well-known/oauth-authorization-server` and check that `protected_resources` includes the company origin and the resources advertised by the MCP endpoints.

Turning the feature off makes both Poppy routes return 404 and removes `protected_resources` from the issuer metadata. Discovery stores nothing. Watch for unexpected 404s on the company domain, and check that the advertised MCP URL points to the public API rather than the web app.

## Which Personal Agents can sign in

Sign-in the way the protocol describes it is offered only to clients the deployment admits. Set `DEN_POPPY_CLIENT_IDS` on den-api to the exact client IDs, separated by commas. Each one is the HTTPS URL of the agent's client metadata document. Leave it unset to admit none; every other OAuth client behaves as before. This setting is separate from the `poppyDiscovery` flag: the flag publishes the documents, the setting decides who gets the Personal Agent sign-in rules.

For an admitted client, den-api refuses the client unless its published metadata has a name, `private_key_jwt`, a `jwks_uri` and redirect URIs on the same host as the client ID (or a loopback redirect on `127.0.0.1` or `[::1]`), and an HTTPS logo if it has one. It refuses a client assertion unless its audience is exactly the issuer as one string, its issuer and subject are the client ID, and it carries `iat`, a `jti`, and an `exp` at most five minutes after `iat`. A reused `jti` is refused. The checks are in `ee/apps/den-api/src/poppy/` and proved by `ee/apps/den-api/test/api/poppy-client-profile.api.test.ts`.

The issuer's metadata now says replies to the client name the issuer (`authorization_response_iss_parameter_supported`). `ee/apps/den-api/test/api/oauth-authorization-response-issuer.api.test.ts` shows it on approval, on decline and on error replies.

## What an admitted Personal Agent gets

- **Sign-in without naming a resource.** The agent may leave out `resource` when it starts sign-in, exchanges the code, or refreshes. OpenWork offers Personal Agents one service, so the token is always for `/mcp/agent` and is refused at every other MCP endpoint. A `resource` the agent does send must still be the one known value.
- **A refresh token from every sign-in.** It is issued even when `offline_access` was not requested, keeps working after the person signs out of the browser, and never carries a permission the person did not approve. The agent can request only `mcp:read`, `mcp:write` and `offline_access`, and must request at least one.
- **Consent to some permissions and not others.** The consent screen shows one checkbox per permission. The token's `scope` is what the person approved; approving nothing is a decline. `/mcp/agent` enforces the approved permissions.
- **Bearer tokens.** `/mcp/agent` accepts only `Authorization: Bearer`, so the access token is not bound to a DPoP key even when the agent sends a proof. The refresh token is bound to the key of that proof.
- **Revocation that takes effect at once.** Revoking a refresh token stops the access tokens of that sign-in on the next request; other sign-ins of the same agent keep working. An unknown refresh token is answered with `invalid_grant`.
- **Disconnect by the member.** With `poppyDiscovery` on, members see **Connected apps** in the dashboard and can disconnect an app from a workspace. That ends its access and refresh tokens for that workspace immediately.

These are proved by `poppy-sign-in-grants.api.test.ts`, `poppy-sign-in-revocation.api.test.ts` and `connected-apps.api.test.ts` in `ee/apps/den-api/test/api/`. The provider changes they rely on are in `patches/@better-auth__oauth-provider@1.7.7.patch`.

## Before turning the flag on

The protocol's validator never completes a real sign-in, so these still need to happen on a staging deployment that is reachable from the internet:

- one sign-in from a real browser through to an MCP call, a refresh, a revocation and a disconnect, through the real edge;
- a decision on which Personal Agents to admit. Only listed client IDs are admitted; accepting any Personal Agent is not built;
- a decision on these known limits: a second revocation of the same refresh token, or its reuse, ends every sign-in of that agent for that person, and can take up to a minute to stop their access tokens; revoking an unknown token answers `400` rather than `200`; a refresh with a missing or wrong DPoP proof answers `invalid_dpop_proof` rather than `invalid_grant`; an assertion from an agent whose clock runs ahead can be refused.
