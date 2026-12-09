# Personal Agent Protocol discovery

`poppyDiscovery` · cloud only · off by default · author: @benjaminshafii

Personal agents can find OpenWork's MCP endpoint, its OAuth issuer, and the permissions they can request. Everyone gets the same public documents. Discovery does not grant access or change how people sign in.

**Keep this flag off in production.** Publishing `poppy.json` without `auth.disabled` tells Personal Agents that sign-in is offered. Poppy-specific sign-in has not been verified. Do not turn the flag on in production until the engineer approves the sign-in milestone or explicitly approves a discovery-only rollout.

## Try it locally

1. Set `DEN_POPPY_ORGANIZATION_DOMAIN` on den-api to a lowercase domain such as `company.example.com` (no scheme or path). Leave it unset to publish nothing. `DEN_POPPY_ORGANIZATION_NAME` defaults to `OpenWork`. Set `DEN_POPPY_ORGANIZATION_LOGO_URI` to a public HTTPS image URL to include a logo.
2. Restart your local cloud-mode den-api. In `/admin` → Features, turn on `poppyDiscovery` **for everyone**. An organization override does not publish public documents.
3. On your local API, open `/.well-known/poppy.json` and `/.well-known/poppy/oauth-protected-resource`. Check the organization details and issuer. Open `/.well-known/oauth-authorization-server` and check that `protected_resources` includes the company origin and the resources advertised by the MCP endpoints.

Turning the feature off makes both Poppy routes return 404 and removes `protected_resources` from the issuer metadata. Discovery stores nothing. Watch for unexpected 404s on the company domain, and check that the advertised MCP URL points to the public API rather than the web app.
