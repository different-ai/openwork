# Personal Agent Protocol discovery

`poppyDiscovery` · cloud only · off by default · author: @benjaminshafii

Personal agents can find OpenWork's MCP endpoint, its OAuth issuer, and the permissions they can request. Everyone gets the same public documents. Discovery does not grant access or change how people sign in.

**Keep this flag off in production.** Publishing `poppy.json` without `auth.disabled` tells Personal Agents that sign-in is offered. Poppy-specific sign-in has not been verified. Do not turn the flag on in production until the engineer approves the sign-in milestone or explicitly approves a discovery-only rollout.

## Try it locally

1. Set `DEN_POPPY_ORGANIZATION_DOMAIN` on den-api to a lowercase domain such as `company.example.com` (no scheme or path). Leave it unset to publish nothing. `DEN_POPPY_ORGANIZATION_NAME` defaults to `OpenWork`. Set `DEN_POPPY_ORGANIZATION_LOGO_URI` to a public HTTPS image URL to include a logo.
2. Restart your local cloud-mode den-api. In `/admin` → Features, turn on `poppyDiscovery` **for everyone**. An organization override does not publish public documents.
3. On your local API, open `/.well-known/poppy.json` and `/.well-known/poppy/oauth-protected-resource`. Check the organization details and issuer. Open `/.well-known/oauth-authorization-server` and check that `protected_resources` includes the company origin and the resources advertised by the MCP endpoints.

Turning the feature off makes both Poppy routes return 404 and removes `protected_resources` from the issuer metadata. Discovery stores nothing. Watch for unexpected 404s on the company domain, and check that the advertised MCP URL points to the public API rather than the web app.

## Which Personal Agents can sign in

Sign-in the way the protocol describes it is offered only to clients the deployment admits. Set `DEN_POPPY_CLIENT_IDS` on den-api to the exact client IDs, separated by commas. Each one is the HTTPS URL of the agent's client metadata document. Leave it unset to admit none; every other OAuth client behaves as before. This setting is separate from the `poppyDiscovery` flag: the flag publishes the documents, the setting decides who gets the Personal Agent sign-in rules.

For an admitted client, den-api refuses the client unless its published metadata has a name, `private_key_jwt`, a `jwks_uri` and redirect URIs on the same host as the client ID (or a loopback redirect on `127.0.0.1` or `[::1]`), and an HTTPS logo if it has one. It refuses a client assertion unless its audience is exactly the issuer as one string, its issuer and subject are the client ID, and it carries `iat`, a `jti`, and an `exp` at most five minutes after `iat`. A reused `jti` is refused. The checks are in `ee/apps/den-api/src/poppy/` and proved by `ee/apps/den-api/test/api/poppy-client-profile.api.test.ts`.

The issuer's metadata now says replies to the client name the issuer (`authorization_response_iss_parameter_supported`). `ee/apps/den-api/test/api/oauth-authorization-response-issuer.api.test.ts` shows it on approval, on decline and on error replies.

## Not built yet

Sign-in the way the protocol describes it still needs, each with a security review first:

- sign-in that starts without naming a resource, then asks for a token for the MCP server;
- a refresh token at every sign-in, and a member-facing way to disconnect an agent;
- consent that lets a person approve some permissions and not others;
- one staged sign-in from a browser through to an MCP call, because the protocol's validator never completes a real sign-in.
