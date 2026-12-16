# Deploy OpenWork on Cloud Run with Okta and LiteLLM

This root creates one self-hosted organization, invites its first owner, creates
Platform and Data teams, enables organization SSO, and grants all members access
to the listed models using their own Okta authorization. Edit
[organization.tf](organization.tf) to change the organization. The Cloud Run job
uses Den's import engine, so CI needs neither a Den administrator token nor a
custom diff script.

## Architecture

```text
Reviewed Terraform root ──► private versioned GCS object (JSON by digest)
          │                              │
          ├─► migration job ─► services ─► configuration job ─► Cloud SQL MySQL
          │                                     ▲
          │                     Secret Manager: two pinned client secrets
          └─► CI discovers SSO callback over HTTPS ─► Okta management API

Enterprise desktop ─► browser ─► Den web ─► Okta organization app
                          └────► Den API ─► Okta model app
Desktop inference ─► AI Gateway ─► LiteLLM /v1 ─► selected model
```

Den uses **MySQL** (Cloud SQL 8.4 by default). This stack does not require
Postgres, a Kubernetes cluster or an always-on configuration worker. LiteLLM
and its own persistence are external. A separate bot on a VM can use HTTPS;
this root does not install that bot. Only the migration job migrates the schema.
If its result is uncertain, inspect the execution before rerunning or promoting.

## Prepare once

1. Start with the [module prerequisites and IAM](../../README.md). Use a private,
   locked remote backend, one writer and a trusted CI runner with Node 24 and
   Google application default credentials. Use matched, digest-pinned images
   containing the configuration CLI and OIDC bootstrap support. An older image
   with the same version label is insufficient.
2. Reserve a dedicated web domain and **all** its subdomains for Den. The web
   and `api.<web>` hosts share a signed session cookie. Put the gateway outside
   that cookie domain. Do not host untrusted apps under it. Independently verify
   control of the email domain before setting `verified_domain`: that assertion
   substitutes for Den's DNS check in this single-organization installation.
3. Provide two active Okta **web** clients with authorization code flow and
   assigned users. Use the tenant root for organization login; use the model
   authorization server, policy, audience and scope accepted by LiteLLM for the
   second app. Confirm the proxy serves the exact model IDs. Keep both client
   secrets in Google Secret Manager; use numeric versions, never `latest`, a
   masked value or a client ID in place of a secret.
4. In a protected CI environment set `OKTA_ORG_URL` to the exact tenant origin
   and `APPROVED_DEN_ORIGIN` to the exact HTTPS web origin, without trailing
   slashes. Inject `OKTA_API_CLIENT_ID`, `OKTA_API_PRIVATE_KEY_ID` and
   `OKTA_API_PRIVATE_KEY` (RSA PEM or private JWK) from CI's secret store.
   Use a service app granted `okta.apps.manage` with administration restricted
   to these two apps. Never expose this job to unreviewed PR code. These values
   are inherited by Node, not passed through Terraform variables.

## Run

From this directory, in a private checkout, prepare `deployment.tfvars` using
real values in place of the placeholders. Keep the checkout's relative module
path. Plans, state and GCS objects contain organization data including email
and subject IDs; restrict access even though they contain only secret references.

```hcl
project_id             = "example-project"
name                   = "exp-den"
openwork_version       = "<matching-release>"
den_api_image          = "<registry>/den-api@sha256:<64-hex>"
den_web_image          = "<registry>/den-web@sha256:<64-hex>"
ai_gateway_image       = "<registry>/openwork-inference@sha256:<64-hex>"
domain_name            = "work.example.org"
ai_gateway_domain_name = "ai.example.org"
verified_domain        = "example.org"
owner_emails           = ["pilot@example.org"]
owner_subject          = "<immutable 00u Okta user ID>"
okta_origin            = "https://example.okta.com"
sso_client_id          = "<organization 0oa app ID>"
sso_client_secret_name = "openwork-sso-client-secret"
sso_client_secret_version = "1"
oidc_issuer            = "https://example.okta.com/oauth2/default"
oidc_scope             = "litellm.access"
oidc_client_id         = "<model 0oa app ID>"
oidc_client_secret_name = "openwork-oidc-client-secret"
oidc_client_secret_version = "1"
litellm_base_url       = "https://models.example.org/v1"
litellm_models         = ["pilot-model"]
```

Use Terraform 1.11+ with the checked-in `.terraform.lock.hcl`. For OpenTofu
1.11+, copy `.terraform.lock.hcl.tofu` to `.terraform.lock.hcl` in a separate
working copy and substitute `tofu` throughout. Use the same tool for the lifetime
of the state.

```sh
terraform init -lockfile=readonly
terraform validate
node --test okta-callbacks.test.mjs
# First deployment only, when the DNS address is not known yet:
terraform apply -var-file=deployment.tfvars -target=google_compute_global_address.gateway
terraform state show google_compute_global_address.gateway
```

Publish A records for `work.example.org`, `api.work.example.org` and
`ai.example.org` pointing to that address. For disposable testing only, omitting
both domains derives `den-<dashed-IP>.sslip.io`, `api.den-<dashed-IP>.sslip.io`
and `ai-<dashed-IP>.sslip.io`; set the protected web origin accordingly.

```sh
terraform plan -var-file=deployment.tfvars -out=reviewed.plan
terraform apply reviewed.plan
terraform output web_url
terraform plan -var-file=deployment.tfvars -detailed-exitcode
```

Review the plan before applying. The configuration job runs after rollout;
a failed job is **not** an automatic service rollback. Check its execution and
Settings → Config for partial work. The callback step waits for web HTTPS,
requires exactly one enabled SSO provider and verifies the authorization URL.
It appends the discovered `/api/auth/sso/callback/<provider-id>` on the web
origin and `/v1/inference-providers/oauth/callback` on the API origin to their
respective clients. It reads back changes and never removes old redirects.
Serialize Okta edits. If TLS is still provisioning, wait for both certificates
to become active and replan. After an uncertain write inspect the client before
retrying. A failed provisioner can be rerun without rebuilding the database.

## Verify first access

Sign in through organization SSO as the invited owner. The invitation starts at
admin. Promotion requires the listed email, a fresh signed ID token from the
pinned issuer for the pinned client and subject, a single matching account, and
no existing human owner. The setup-code path is disabled in this mode. This
example grants organization ownership, not platform administration. If the
role stays admin, check the immutable ID, app assignment, invitation and linked
accounts. Changing the pin does not transfer ownership.

Link OpenWork Enterprise to `web_url`, finish browser login, and complete model
sign-in if prompted. Select the company model. Put `{"planned":87,"ready":29}`
in `rollout.json` in an isolated workspace and ask: "Read rollout.json. How many
instances are pending? Show the calculation." Verify the file-read step and
`87 − 29 = 58`. Use new numbers for a repeat run.

![Enterprise desktop: one file read and the calculated answer](desktop-proof.png)

## Day two

| Change | Reviewed edit and verification |
| --- | --- |
| Add a model | Confirm upstream availability, then set `litellm_models = ["pilot-model", "second-model"]`. The group follows the list. Apply, refresh desktop discovery and send a request to each model. This grant is organization-wide. |
| Rotate a model secret | With an approved overlapping Okta credential already stored as version 2, change only `oidc_client_secret_version = "2"`. Apply and test a fresh authorization and completion before retiring version 1. For organization login use `sso_client_secret_version` and a new browser session. Never change database or encryption counters for this. |
| Detect and fix drift | A plan exit code of 0 covers Terraform state, not dashboard edits or externally removed redirects. Compare a protected `openwork config pull` export against the declared areas. To restore declared values, change `config_run_id = "2"` and apply. For callbacks alone plan with `-replace=terraform_data.okta_callbacks`. |
| Roll back | Revert the desired fields and pin any still-valid previous secret versions. Review and apply with a new run ID. A Settings → Config restore must also be reconciled in Git. Merge retains omitted resources. Only use `mirror` plus `organization_config_allow_delete = true` after reviewing **all** omissions in each included area. Never roll back the database automatically. |

Keep old redirects until cutover is verified, then retire them explicitly before
releasing the old DNS names. On teardown, inventory retained objects, SQL backups,
secret versions and Okta registrations; destroying Terraform state alone does not
remove these dependencies.

## Evidence and limits · 2026-12-15

Terraform 1.16.5 and OpenTofu 1.13.11 rendered identical configuration. A fresh
MySQL test applied the rendered areas using a local model discovery endpoint and
reported `unchanged` after owner promotion. A separate live Cloud Run replica
used a transformed organization export: 606 changes, zero failures, then zero
writes on reconciliation. A fresh Okta session returned owner; model discovery
and two completions succeeded. The screenshot is from the real desktop run.
Live callback verification used existing registrations; tests cover adding,
preserving and rereading redirects. This is not a fresh one-command production
deployment of this exact root. Storage-backed artifacts and external workflows
need separate migration.
