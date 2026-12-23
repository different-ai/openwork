# Model sign-in with company SSO

- **Feature:** `ssoModelSignIn`
- **Deployments:** `cloud`, `self_hosted`
- **Availability:** Generally available on Cloud; on by default on self-hosted deployments, where administrators can still turn it off.
- **Author:** `benjaminshafii`
- **Product guide:** [`packages/docs/ai-gateway/litellm-company-sso.mdx`](../../../packages/docs/ai-gateway/litellm-company-sso.mdx)

## What it does

Adds a fifth LiteLLM mode, **Company SSO sign-in** (`mode=oidc`), next to Microsoft sign-in (`mode=entra`). Each member signs in once with the company's own OpenID Connect identity provider. Den keeps their access and refresh tokens encrypted, and the gateway sends the member's access token to a LiteLLM proxy that runs JWT auth.

- Den sends the identity provider's normal sign-in, with no `prompt` parameter. A member who is already signed in there and has consented comes straight back without a screen. Den does not try `prompt=none` first: Okta developer orgs answer a failed `prompt=none` with their own error page instead of redirecting back, which leaves the member stuck.
- The issuer is stored on the provider (`settings.litellm.oidcIssuer`). It is not reused from the organization's SSO connection: that connection may be SAML, and Okta's org authorization server issues tokens only Okta can check. den-web prefills the form from an enabled OIDC SSO connection and adds `/oauth2/default` for an Okta org issuer.
- Den accepts an issuer only when its discovery document names exactly that issuer, over https (or an http origin in `GATEWAY_EGRESS_ALLOWED_ORIGINS`). A token is kept only when its access token's `iss` is that issuer.
- Sign-in scopes are `openid profile offline_access <apiScope>`. The organization's SSO sign-in request is unchanged (`openid email profile`).

## Self-hosted rollout

The `ssoModelSignIn` rollout still applies on self-hosted deployments. On Cloud, old rollout settings no longer affect availability; Gateway management permissions and model access grants still apply.

With the self-hosted flag off, Den refuses to create or edit an `oidc` provider and refuses `oauth/start`, `browser-status`, `browser-start` and the callback with `403 feature_disabled`. The gateway drops `oidc` grants, so members lose those models at once. Stored providers and sign-ins are kept and work again when the flag is turned back on. The other LiteLLM modes, Microsoft sign-in and Foundry, Vertex and Bedrock sign-in are unaffected.

## Storage

| Where | What |
| --- | --- |
| `settings.litellm` | `keySource: "oidc"`, `oidcIssuer`, `oidcScope` |
| Credential set "Company sign-in" | `oauth_client_id`, encrypted `oauth_client_secret` |
| Member credential | kind `oauth_oidc`: `accessToken`, `refreshToken`, `tokenType`, `oidcIdentity { issuer, subject, userName, clientId, scope, authorizationRevision }` |

Migration `0227_gateway_oidc_sign_in.sql` adds the `oauth_oidc` credential kind. Nothing existing is renamed.

## Evidence

- Gateway: `ee/apps/gateway/test/litellm-oidc-sign-in.test.ts`.
- den-web: `litellm-provider-data.test.ts`.
- Real Okta and LiteLLM proof is recorded in the PR.
