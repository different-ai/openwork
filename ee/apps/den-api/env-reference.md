# Den API environment reference

<!-- Generated with pnpm --filter @openwork-ee/den-api env:reference:write. Edit env-reference.json, not this file. -->

**Start with MySQL and one organization.** Set `DEN_BASE_URL`, `DATABASE_URL`, `BETTER_AUTH_SECRET` and `DEN_DB_ENCRYPTION_KEY`. Use two independent secrets, at least 32 characters each. Keep the encryption key across upgrades. Set `DEN_BOOTSTRAP_ADMIN_EMAILS` for the first administrator. For private code-based setup, also supply a one-time code or its file. Leave the rest unset unless the installation needs it.

[Example](.env.example) · [Ownership audit](config-audit.md) · [Machine-readable inventory](env-reference.json) · [Schema](src/env-schema.ts) · [Parser](src/env.ts)

Restart Den API after changing its environment. Apply build inputs when producing the next build. Changes do not rewrite persisted settings. Defaults describe absent variables, not empty strings or overrides supplied by Helm, Compose or a hosting platform.

Owner means who normally sets the value: **operator** for installation choices, **platform** for service infrastructure, **release** for build and distribution, **engineering** for internal behavior and tests. A group is not an access rule. **No reader** means no downstream Den API use was found, not permission to remove the setting.

[Core (12)](#core) · [Optional capabilities (95)](#optional-capabilities) · [Hosted services (94)](#hosted-services) · [Compatibility and build (17)](#compatibility-and-build) · [Internal tuning (40)](#internal-tuning) · [Other readers](#other-readers)

## Core

### Base installation

| Setting | Owner / kind | If omitted | Purpose and caveats |
| --- | --- | --- | --- |
| `DEN_BASE_URL` | operator / infrastructure | Required unless BETTER_AUTH_URL is set | Set the canonical Den origin and derive public API, auth, and MCP defaults |
| `DATABASE_URL` | operator / infrastructure | Required for MySQL; omission defaults to PlanetScale unless DB_MODE is set | Connect Den to its primary MySQL database; selects MySQL when DB_MODE is unset |
| `BETTER_AUTH_SECRET` | operator / infrastructure | Required (minimum 32 characters) | Configure the Better Auth secret used for sessions and Den token signatures |
| `DEN_DB_ENCRYPTION_KEY` | operator / infrastructure | Required (minimum 32 characters after trimming) | Set the Den master key for encrypting stored secrets |
| `DEN_BOOTSTRAP_ADMIN_EMAILS` | operator / policy | No platform admin seeds or fallback setup addresses | Seed the platform admin allowlist and provide fallback first-admin setup emails. Review: Removing an email from the environment does not revoke persisted allowlist entries |
| `DEN_INITIAL_ADMIN_BOOTSTRAP_CODE` | operator / policy | Read DEN_INITIAL_ADMIN_BOOTSTRAP_CODE_FILE if configured; otherwise code-based setup is unavailable | Set the code for initial administrator setup before any auth user exists |
| `PORT` | operator / infrastructure | 8790 TCP | Set the Den API HTTP listening port |
| `DATABASE_REDIS_URL` | operator / infrastructure | Unset; no Redis cache or cross-instance remote-session signaling via Redis | Connect Den caching and remote-session signaling to Redis |
| `DEN_ORG_MODE` | operator / policy | single_org | Choose one deployment organization or allow multiple organizations |
| `DEN_SINGLE_ORG_NAME` | operator / policy | OpenWork | Name the singleton organization when Den creates it |
| `DEN_SINGLE_ORG_SLUG` | operator / policy | default | Set the slug Den uses to look up and create the singleton organization |
| `DEN_SINGLE_ORG_OWNER_EMAILS` | operator / policy | No email restriction; code-based setup falls back to DEN_BOOTSTRAP_ADMIN_EMAILS | Restrict who may claim singleton ownership and set preferred first-admin setup emails. An empty list does not block otherwise eligible users from claiming ownership |

## Optional capabilities

### Origins and network

| Setting | Owner / kind | If omitted | Purpose and caveats |
| --- | --- | --- | --- |
| `DEN_API_PUBLIC_URL` | operator / infrastructure | Prefix the Den web host with api.; dev loopback uses http://127.0.0.1:{PORT} | Sets the public Den API base for OAuth callbacks, MCP, and API discovery. Managed release installers require an explicit origin, not this derived value |
| `CORS_ORIGINS` | operator / policy | No extra origins; uses DEN_BASE_URL and BETTER_AUTH_URL web origins when configured | Adds browser origins to the Den API CORS allowlist and public URL trust |
| `DEN_BETTER_AUTH_TRUSTED_ORIGINS` | operator / policy | No extra origins; uses DEN_BASE_URL and BETTER_AUTH_URL web origins when configured | Adds trusted Better Auth origins and Den public URL trust |
| `DEN_BETTER_AUTH_COOKIE_DOMAIN` | operator / infrastructure | Better Auth web hostname if both URLs use HTTPS and public API is its subdomain; otherwise host-only | Sets the shared domain for Den authentication cookies |
| `DEN_AUTH_COOKIE_PREFIX` | operator / compatibility | openwork-den | Names Den authentication cookies to isolate sessions across deployments. Review: Den Web session cleanup hardcodes default and legacy prefixes |
| `DEN_TRUSTED_PROXIES` | operator / policy | No trusted proxy ranges; X-Forwarded-For must be a single address | Defines proxy IPs or CIDRs skipped when resolving client IP for auth and rate limits. Invalid proxy entries are ignored |
| `DEN_WEB_APP_HOSTS` | operator / infrastructure | No extra hosts; adds hostnames from configured Den and Better Auth web origins | Adds web proxy hosts for desktop sign-in handoff and MCP resource derivation |
| `DEN_DESKTOP_DEN_BASE_URL` | operator / infrastructure | Request-derived when available; fallback is the Better Auth web origin plus /api/den | Overrides the fallback Den URL sent to Desktop at sign-in |
| `DEN_MARKETING_URL` | operator / infrastructure | DEN_BASE_URL web origin if configured; otherwise unset | Sets the nominal Den marketing site URL. No reader: Parsed and exported but no runtime consumer |
| `DATABASE_REDIS_ALLOW_INSECURE_INTERNAL` | operator / policy | Off; non-loopback Redis requires rediss:// | Allows non-loopback plaintext Redis for trusted networks |

### First administrator and sign-in

| Setting | Owner / kind | If omitted | Purpose and caveats |
| --- | --- | --- | --- |
| `DEN_INITIAL_ADMIN_BOOTSTRAP_CODE_FILE` | operator / infrastructure | No code from disk; direct code still works | Read the one-time first-admin setup code from a secret file. Alternative: The direct setup code takes precedence over the file |
| `DEN_SINGLE_ORG_ALLOW_PUBLIC_SIGNUP` | operator / policy | Off in single-org mode; not applied in multi-org mode | Allow public self-service signup in a singleton organization |
| `DEN_REQUIRE_EMAIL_VERIFICATION` | operator / policy | On in multi-org mode unless OPENWORK_DEV_MODE=1; otherwise off | Require verified email for password sign-in and organization invitations. Only an explicit false (case-insensitive) disables it; blank enables it |
| `DEN_PASSWORD_BREACH_SCREENING_ENABLED` | operator / policy | On | Reject known breached passwords on signup, change, and reset. Only an explicit false (case-insensitive) disables it; blank enables it |
| `DEN_API_KEY_RATE_LIMIT_MAX` | operator / tuning | 600 requests per 60 seconds per new key | Set the stored quota for newly issued organization API keys |
| `GITHUB_CLIENT_ID` | operator / capability | Unset; GitHub sign-in requires both OAuth credentials | Identify the OAuth app for GitHub sign-in |
| `GITHUB_CLIENT_SECRET` | operator / capability | Unset; GitHub sign-in requires both OAuth credentials | Authenticate the OAuth app for GitHub sign-in |
| `GOOGLE_CLIENT_ID` | operator / capability | Unset; Google sign-in requires both OAuth credentials | Identify the OAuth app for Google sign-in |
| `GOOGLE_CLIENT_SECRET` | operator / capability | Unset; Google sign-in requires both OAuth credentials | Authenticate the OAuth app for Google sign-in |
| `DEN_SCIM_RATE_LIMIT_MAX` | operator / tuning | 1500 authenticated requests per organization per 60 seconds | Set the organization-wide rate limit for authenticated SCIM provisioning |

### Email

| Setting | Owner / kind | If omitted | Purpose and caveats |
| --- | --- | --- | --- |
| `EMAIL_FROM` | operator / infrastructure | Required for external delivery | Sets the sender for Den outbound email |
| `EMAIL_SUPPORT_ADDRESS` | operator / policy | Cloud: team@openworklabs.com; self-hosted: inviter if available, no abuse link | Sets the organization invitation reply-to and abuse-report address |
| `RESEND_API_KEY` | operator / infrastructure | Unset; Resend is not selected | Authenticates Resend delivery when EMAIL_URL and SMTP_HOST are unset |
| `SMTP_HOST` | operator / infrastructure | Unset; legacy SMTP is not selected | Selects the legacy SMTP relay when EMAIL_URL is unset. Review: Overlaps EMAIL_URL SMTP configuration, but legacy TLS behavior differs |
| `SMTP_PORT` | operator / infrastructure | TCP port 587 for legacy SMTP | Sets the legacy SMTP relay port |
| `SMTP_USER` | operator / infrastructure | Unset; no legacy SMTP authentication | Sets the username for legacy SMTP authentication |
| `SMTP_PASS` | operator / infrastructure | Unset; readiness requires it if SMTP_USER is set | Sets the password for legacy SMTP authentication |
| `SMTP_SECURE` | operator / infrastructure | False; opportunistic STARTTLS for legacy SMTP | Enables implicit TLS instead of opportunistic STARTTLS for legacy SMTP |
| `EMAIL_URL` | operator / infrastructure | Falls back to SMTP_HOST, then RESEND_API_KEY, then dev sink in dev mode; otherwise unconfigured | Selects SMTP, SMTPS, or Amazon SES ahead of legacy transport settings. Review: Lifecycle delivery checks ignore EMAIL_URL, so URL-only email does not enable campaigns outside dev mode |

### MCP, connectors and apps

| Setting | Owner / kind | If omitted | Purpose and caveats |
| --- | --- | --- | --- |
| `DEN_MCP_RESOURCE_URL` | operator / infrastructure | Public API URL + /mcp with DEN_BASE_URL; otherwise dev loopback /mcp or a resource derived from the auth origin | Overrides the parent MCP resource identifier and adds it to first-party resource matching. Review: API public URL already supplies the API resource and takes precedence for agent and library endpoint resources |
| `DEN_MCP_ADDITIONAL_RESOURCES` | operator / compatibility | No extra resources | Adds comma-separated absolute MCP resource URLs for first-party and legacy resource matching |
| `DEN_MCP_CLAIM_NAMESPACE` | operator / infrastructure | Effective BETTER_AUTH_URL (derived from DEN_BASE_URL if omitted) | Sets the prefix of Den-specific MCP token claim names |
| `DEN_ALLOW_PRIVATE_MCP_URLS` | operator / policy | On in dev mode; off otherwise | Allows private MCP URLs and relaxes related outbound URL checks. Also affects OIDC discovery, secret fetches, sandbox links and native-event callbacks |
| `DEN_APP_MCP_SERVERS_ENABLED` | operator / capability | On | Enables building and serving OpenWork Apps on this deployment. Review: Also makes legacy workflow-bound artifact views read-only |
| `DEN_GENERATED_ARTIFACT_VIEWS_ENABLED` | engineering / rollout | Off | Exposes legacy workflow-bound generated artifact views and their tools. Review: This switch is separate from DEN_APP_MCP_SERVERS_ENABLED |
| `DEN_CONFIG_BLOB_SECRET_ENV_ALLOWLIST` | operator / policy | No environment secrets allowed | Allows matching OPENWORK_IMPORT_ environment secrets in self-hosted configuration imports |
| `GITHUB_CONNECTOR_APP_ID` | operator / capability | Required for live GitHub connector operations | Identifies the GitHub App used to access connector installations |
| `GITHUB_CONNECTOR_APP_CLIENT_ID` | operator / capability | Unset | Declares a GitHub connector OAuth client ID. No reader: Parsed and chart-wired but not consumed by the Den API connector |
| `GITHUB_CONNECTOR_APP_CLIENT_SECRET` | operator / capability | Unset | Declares a GitHub connector OAuth client secret. No reader: Parsed and chart-wired but not consumed by the Den API connector |
| `GITHUB_CONNECTOR_APP_PRIVATE_KEY` | operator / capability | Required for live GitHub connector operations | Signs GitHub App JWTs to authenticate connector installation requests |
| `GITHUB_CONNECTOR_APP_WEBHOOK_SECRET` | operator / capability | GitHub connector webhook returns HTTP 503 | Verifies signed GitHub connector webhook deliveries before queuing sync |

### Desktop releases

| Setting | Owner / kind | If omitted | Purpose and caveats |
| --- | --- | --- | --- |
| `OPENWORK_INSTALLER_ARTIFACTS_DIR` | operator / infrastructure | No local lookup; redirect to release asset | Serve matching desktop installers from a local directory before redirecting |
| `OPENWORK_INSTALLER_RELEASE_TAG` | release / build | Bundled desktop version in static mode; otherwise stable single-org service tag or latest discovered version, with cached or bundled fallback | Pin the default desktop installer release tag; organization version rules can override it |
| `OPENWORK_INSTALLER_RELEASE_REPO` | release / infrastructure | different-ai/openwork | Select the GitHub repository for desktop release discovery and installer download URLs |
| `OPENWORK_INSTALLER_CACHE_DIR` | operator / infrastructure | System temp directory + /openwork-desktop-artifacts (parsed only) | Configure the intended desktop installer disk cache directory. No reader: Den parses the path but the installer service does not use it |
| `DEN_DESKTOP_RELEASES_BASE_URL` | platform / infrastructure | https://api.github.com in github mode; unused in static mode | Override the GitHub-compatible API endpoint for desktop release metadata, not installer downloads |
| `DEN_DESKTOP_RELEASES_MODE` | operator / infrastructure | github | Discover desktop release metadata via GitHub or use bundled metadata for offline deployments |

### Automations, dashboards and audit

| Setting | Owner / kind | If omitted | Purpose and caveats |
| --- | --- | --- | --- |
| `DEN_AUTOMATIONS_ENABLED` | operator / capability | On if the runtime is on; both default on | Enable desktop automations and advertise automation availability to desktop clients. Review: Also supplies the runtime default when DEN_AUTOMATIONS_RUNTIME_ENABLED is unset |
| `DEN_AUTOMATIONS_RUNTIME_ENABLED` | platform / capability | Uses DEN_AUTOMATIONS_ENABLED if set; otherwise on | Enable Den automation routes, scheduling and cloud automation runtime. Review: Desktop automations still require DEN_AUTOMATIONS_ENABLED; the switches are not interchangeable |
| `DEN_AUTOMATIONS_MAX_CONCURRENCY` | platform / tuning | 4 concurrent runs | Cap non-headless cloud automation runs in the Web execution pool |
| `DEN_HEADLESS_AUTOMATIONS_MAX_CONCURRENCY` | platform / tuning | 16 concurrent runs | Cap cloud automation runs in the headless execution pool |
| `DEN_DASHBOARDS_ENABLED` | engineering / rollout | Off | Expose dashboards to desktop clients through Den desktop configuration |
| `DEN_AUDIT_CAPTURE_ENABLED` | operator / policy | On | Allow deployment-wide audit event capture, subject to organization policy and entitlement |
| `DEN_AUDIT_VISIBILITY_ENABLED` | operator / policy | On | Expose organization audit logs and audit settings independently of event capture |
| `DEN_AUDIT_SELF_HOSTED_ENABLED` | operator / entitlement | Off; normal audit plan eligibility applies | Grant installation-wide audit eligibility independently of plan. Review: Despite the name, this grant is not restricted to self-hosted deployments |
| `DEN_MAINTENANCE_TOKEN` | platform / infrastructure | Unset; maintenance endpoints return 404 | Authenticate internal audit usage refresh, retention pruning and GitHub reconciliation |
| `DEN_PLATFORM_AUDIT_RETENTION_DAYS` | operator / policy | 30 days | Set the age threshold for pruning platform audit events |
| `DEN_AUDIT_RETENTION_DAYS` | operator / policy | 90 days | Set the age threshold for pruning organization audit operations under delete_oldest policies |
| `DEN_OAUTH_TOKEN_RETENTION_GRACE_DAYS` | platform / policy | 7 days | Set the time after OAuth access token expiry before rows are eligible for pruning |

### Runner, Workbot and gateway

| Setting | Owner / kind | If omitted | Purpose and caveats |
| --- | --- | --- | --- |
| `DEN_HEADLESS_RUNNER_TOKEN` | operator / infrastructure | No runner client or Workbot readiness; requires DEN_HEADLESS_RUNNER_URL for runner calls | Authenticate Den calls to the headless runner and authenticate Workbot telemetry and readiness. Review: Shared across headless runner and Workbot auth; client and readiness require at least 32 characters |
| `DEN_HEADLESS_RUNNER_CALLBACK_TOKEN` | operator / infrastructure | Headless runner callback routes return 404 | Authenticate runner-to-Den callbacks for token exchange, session indexing, and other turn operations. Review: Startup requires at least 32 characters and a different value from DEN_HEADLESS_RUNNER_TOKEN |
| `DEN_AGENT_EVALUATION_API_KEY` | platform / capability | Evaluation unavailable; support triage and harness feedback workers do not start | Authorize model-backed support triage, harness feedback, and proactive agent checks |
| `GATEWAY_PROXY_BASE_URL` | operator / infrastructure | INFERENCE_PROXY_BASE_URL if set; required otherwise when GATEWAY_ENABLED=true; legacy inference defaults to http://127.0.0.1:8791 | Set the internal inference gateway origin and fallback for unconfigured public origins. INFERENCE_PROXY_BASE_URL also participates in desktop model origin selection |
| `DEN_GATEWAY_KEY` | operator / infrastructure | Browser gateway resolve route returns 404 | Authenticate the OpenWork Web browser gateway when resolving a user's Cloud instance |
| `DEN_GATEWAY_ORIGIN` | operator / policy | No configured browser gateway origin; signed preview origin checks still apply | Allow one exact HTTPS browser gateway origin for OpenWork Web sign-in handoff returns |

### Artifact storage

| Setting | Owner / kind | If omitted | Purpose and caveats |
| --- | --- | --- | --- |
| `DEN_ARTIFACT_STORAGE_BACKEND` | platform / infrastructure | Workerd if its URL and token are set; otherwise local in dev mode, unavailable outside dev mode | Selects the artifact storage backend for new saves and enables legacy celld drain when requested. Review: Retire the celld mode after the migration drain completes |
| `DEN_ARTIFACT_STORAGE_LOCAL_DIR` | platform / infrastructure | openwork-den-artifact-storage under the system temp directory for the dev local backend | Sets the directory used by the local artifact SQLite backend |
| `DEN_ARTIFACT_STORAGE_CELL_URL` | platform / compatibility | Falls back to DEN_ARTIFACT_STORAGE_CELLD_URL; required in celld drain mode | Sets the legacy celld source endpoint for existing artifact data during the drain. Review: Remove with the legacy celld drain after migration |
| `DEN_ARTIFACT_STORAGE_CELL_TOKEN` | platform / compatibility | Falls back to DEN_ARTIFACT_STORAGE_CELLD_TOKEN; required in celld drain mode | Authenticates artifact storage requests to the legacy celld source during the drain. Review: Remove with the legacy celld drain after migration |
| `DEN_ARTIFACT_STORAGE_WORKERD_URL` | platform / infrastructure | Required with workerd or celld mode or if the workerd token is set | Sets the workerd endpoint for primary artifact storage |
| `DEN_ARTIFACT_STORAGE_WORKERD_TOKEN` | platform / infrastructure | Required with workerd or celld mode or if the workerd URL is set | Authenticates artifact storage requests to the primary workerd endpoint |
| `DEN_ARTIFACT_STORAGE_CELLD_URL` | platform / compatibility | Use DEN_ARTIFACT_STORAGE_CELL_URL in drain mode; otherwise ignored | Supplies the legacy celld source endpoint when the current setting is omitted. Alias: DEN_ARTIFACT_STORAGE_CELL_URL; values must match if both are set in drain mode |
| `DEN_ARTIFACT_STORAGE_CELLD_TOKEN` | platform / compatibility | Use DEN_ARTIFACT_STORAGE_CELL_TOKEN in drain mode; otherwise ignored | Supplies the legacy celld storage bearer when the current setting is omitted. Alias: DEN_ARTIFACT_STORAGE_CELL_TOKEN; values must match if both are set in drain mode |
| `DEN_ARTIFACT_STORAGE_MAX_BYTES` | operator / tuning | 20971520 bytes (20 MiB) per artifact | Caps bytes of saved values across all collections in an artifact |
| `DEN_ARTIFACT_STORAGE_MAX_ROWS` | operator / tuning | 10000 rows per artifact | Caps saved rows across all collections in an artifact |

### Connected app identity

| Setting | Owner / kind | If omitted | Purpose and caveats |
| --- | --- | --- | --- |
| `DEN_POPPY_ORGANIZATION_DOMAIN` | platform / capability | Poppy discovery not published | Publishes Poppy discovery and protected resource metadata for the configured domain in Cloud |
| `DEN_POPPY_ORGANIZATION_NAME` | platform / capability | OpenWork | Sets the organization display name in Poppy discovery |
| `DEN_POPPY_ORGANIZATION_LOGO_URI` | platform / capability | No logo | Adds a public HTTPS organization logo to Poppy discovery |
| `DEN_POPPY_CLIENT_IDS` | platform / policy | No Poppy clients admitted | Admits exact client metadata URLs to Poppy OAuth sign-in |

### Sandbox link

| Setting | Owner / kind | If omitted | Purpose and caveats |
| --- | --- | --- | --- |
| `DEN_SANDBOX_LINK_URL` | operator / infrastructure | No deployment link if all six settings unset; otherwise required | Sets the Differently server address for the deployment fallback sandbox link |
| `DEN_SANDBOX_LINK_PROJECT_ID` | operator / infrastructure | No deployment link if all six settings unset; otherwise required | Selects the Differently project for the deployment fallback sandbox link |
| `DEN_SANDBOX_LINK_TEMPLATE` | operator / infrastructure | No deployment link if all six settings unset; otherwise required | Selects the Differently workspace template for the deployment fallback sandbox link |
| `DEN_SANDBOX_LINK_API_KEY` | operator / infrastructure | No deployment link if all six settings unset; otherwise required | Authenticates the deployment fallback sandbox link to the Differently project |
| `DEN_SANDBOX_LINK_PORT_MODE` | operator / compatibility | native when deployment link configured | Selects native exposed ports or browser gateway for linked sandboxes |
| `DEN_SANDBOX_LINK_CONTRACT_COMMIT` | operator / compatibility | No version pin; portable Workbot verification unavailable on this link | Sets the expected Differently server commit for workspace compatibility checks |

### Secrets broker

| Setting | Owner / kind | If omitted | Purpose and caveats |
| --- | --- | --- | --- |
| `DEN_SECRETS_BROKER_PUBLIC_KEY` | operator / infrastructure | New org secrets use local HKDF wrapping from DEN_DB_ENCRYPTION_KEY | Wraps new org secret data keys with RSA-OAEP using the broker public key |
| `DEN_SECRETS_BROKER_PRIVATE_KEY` | operator / infrastructure | Cannot decrypt RSA-wrapped org secrets; local envelopes unaffected | Unwraps RSA-wrapped org secret data keys using the broker private key |

### Cloud coding

| Setting | Owner / kind | If omitted | Purpose and caveats |
| --- | --- | --- | --- |
| `GITHUB_CLOUD_CODING_APP_ID` | operator / capability | Required for Cloud coding GitHub setup | Identifies the Cloud coding GitHub App in app authentication |
| `GITHUB_CLOUD_CODING_APP_SLUG` | operator / capability | Required for Cloud coding GitHub setup | Selects the Cloud coding GitHub App installation page |
| `GITHUB_CLOUD_CODING_APP_CLIENT_ID` | operator / capability | Required for Cloud coding GitHub setup | Identifies the Cloud coding GitHub OAuth client for user authorization and token operations |
| `GITHUB_CLOUD_CODING_APP_CLIENT_SECRET` | operator / capability | Required for Cloud coding GitHub setup | Authenticates the Cloud coding GitHub OAuth client for token operations |
| `GITHUB_CLOUD_CODING_APP_PRIVATE_KEY` | operator / capability | Required for Cloud coding GitHub setup | Signs Cloud coding GitHub App authentication tokens |
| `GITHUB_CLOUD_CODING_APP_WEBHOOK_SECRET` | operator / capability | GitHub webhook returns 503 | Verifies signatures on Cloud coding GitHub event deliveries. Review: Cloud coding readiness does not require the webhook secret |
| `GITHUB_CLOUD_CODING_API_BASE` | engineering / compatibility | https://api.github.com | Overrides the Cloud coding GitHub REST API base |
| `GITHUB_CLOUD_CODING_WEB_BASE` | engineering / compatibility | https://github.com | Overrides Cloud coding GitHub OAuth, installation, settings, and clone URLs |

## Hosted services

### OpenWork Web and cloud computers

| Setting | Owner / kind | If omitted | Purpose and caveats |
| --- | --- | --- | --- |
| `DEN_OPENWORK_WEB_ENABLED` | operator / capability | Off | Enable OpenWork Web deployment-wide; also enable cloud hosting in single-org mode. Review: Complimentary org access can still allow Web when off |
| `CLOUD_RUNTIME_PROVIDER` | platform / infrastructure | PROVISIONER_MODE if set; otherwise stub | Select the Den worker provisioning backend. Review: PROVISIONER_MODE is a legacy fallback; only Daytona backs the Cloud runtime |
| `WORKER_URL_TEMPLATE` | engineering / infrastructure | https://workers.local/{workerId} | Build stub worker URLs by substituting the worker ID |
| `WORKER_ACTIVITY_BASE_URL` | platform / infrastructure | BETTER_AUTH_URL, otherwise the Web URL derived from DEN_BASE_URL | Set the origin for Cloud worker activity heartbeats to Den |
| `DAYTONA_API_URL` | platform / infrastructure | https://app.daytona.io/api | Set the Daytona API endpoint used by Den |
| `DAYTONA_API_KEY` | platform / infrastructure | Required for the Daytona provider | Authenticate Den to the Daytona API |
| `DAYTONA_TARGET` | platform / infrastructure | Unset; no target override passed to Daytona | Select the Daytona deployment target for Cloud workers |
| `DAYTONA_SNAPSHOT` | release / build | Required for Daytona linux-vm; otherwise no default snapshot | Select the default prebuilt Daytona runtime snapshot and its image version |
| `DAYTONA_SANDBOX_CLASS` | platform / infrastructure | container | Choose container or Linux microVM isolation for Daytona Cloud workers |
| `DAYTONA_SANDBOX_IMAGE` | release / build | node:24.22.1-bookworm | Select the Daytona runtime image for workers created without a snapshot |
| `DAYTONA_SANDBOX_CPU` | platform / tuning | 2 vCPU | Set default Daytona worker CPU for image-based creation; size resources can override |
| `DAYTONA_SANDBOX_MEMORY` | platform / tuning | 4 GB | Set default Daytona worker memory for image-based creation; size resources can override |
| `DAYTONA_SANDBOX_DISK` | platform / tuning | 8 GB | Set default Daytona worker disk for image-based creation; size resources can override |
| `DAYTONA_SANDBOX_PUBLIC` | operator / policy | Off (private) | Allow Daytona Cloud worker sandboxes to expose public ports |
| `DAYTONA_SANDBOX_AUTO_STOP_INTERVAL` | platform / tuning | 0 minutes (disabled) | Set Daytona container idle auto-stop independently of Den's idle loop. Review: Linux microVMs force auto-stop off and use DAYTONA_SANDBOX_AUTO_PAUSE_INTERVAL |
| `DAYTONA_SANDBOX_AUTO_PAUSE_INTERVAL` | platform / tuning | 5 minutes for Linux microVMs; not sent for containers | Set Daytona memory-preserving idle auto-pause independently of Den's idle loop |
| `DAYTONA_SANDBOX_AUTO_ARCHIVE_INTERVAL` | platform / tuning | 10080 minutes (7 days) for containers; not sent for Linux microVMs | Set Daytona container auto-archive delay |
| `DAYTONA_SANDBOX_AUTO_DELETE_INTERVAL` | operator / policy | -1 (disabled; positive values in minutes) | Set Daytona auto-delete delay; positive values also enable a renewable microVM retention lease |
| `DAYTONA_SIGNED_PREVIEW_EXPIRES_SECONDS` | platform / policy | 86400 seconds (24 hours) | Set the requested lifetime of signed Daytona worker preview URLs. Review: Cloud runtime clamps the lifetime to 1 through 86400 seconds |
| `DAYTONA_SANDBOX_NAME_PREFIX` | platform / infrastructure | den-daytona-worker | Prefix Daytona Cloud worker sandbox names for creation and lookup |
| `DAYTONA_SHARED_VOLUME_NAME` | platform / infrastructure | DAYTONA_VOLUME_NAME_PREFIX if set; otherwise den-daytona-workers | Daytona shared volume for per-computer workspace and data subpaths |
| `DAYTONA_WORKSPACE_MOUNT_PATH` | platform / infrastructure | /workspace | Daytona sandbox mount path for persistent workspace files |
| `DAYTONA_DATA_MOUNT_PATH` | platform / infrastructure | /persist/openwork | Daytona sandbox mount path for persistent data and checkpoints |
| `DAYTONA_RUNTIME_WORKSPACE_PATH` | platform / infrastructure | /tmp/openwork-workspace | OpenWork runtime workspace path inside the Daytona sandbox |
| `DAYTONA_RUNTIME_DATA_PATH` | platform / infrastructure | /tmp/openwork-data | OpenWork runtime data path inside the Daytona sandbox |
| `DAYTONA_SIDECAR_DIR` | platform / infrastructure | /tmp/openwork-sidecars | Daytona runtime directory for UI discovery and checkpoint sidecar files |
| `DAYTONA_OPENWORK_PORT` | platform / infrastructure | 8787 | OpenWork server and preview endpoint port inside the Daytona sandbox |
| `DAYTONA_OPENCODE_PORT` | engineering / compatibility | 4096 parsed; no runtime effect | Intended OpenCode port inside the Daytona sandbox. No reader: Den parses this setting and Helm emits it, but the runtime never consumes it |
| `DAYTONA_SNAPSHOT_SMALL` | release / build | Unset; size requires a complete resource trio and no DAYTONA_SNAPSHOT | Daytona prepared snapshot for small cloud computers |
| `DAYTONA_SANDBOX_CPU_SMALL` | platform / tuning | No override; without a size snapshot the size requires all three resources and no DAYTONA_SNAPSHOT | CPU cores for image-based small Daytona cloud computers. Review: Snapshot-backed sizes can report a CPU override that Daytona ignores |
| `DAYTONA_SANDBOX_MEMORY_SMALL` | platform / tuning | No override; without a size snapshot the size requires all three resources and no DAYTONA_SNAPSHOT | Memory in GB for image-based small Daytona cloud computers. Review: Snapshot-backed sizes can report a memory override that Daytona ignores |
| `DAYTONA_SANDBOX_DISK_SMALL` | platform / tuning | No override; without a size snapshot the size requires all three resources and no DAYTONA_SNAPSHOT | Disk in GB for image-based small Daytona cloud computers. Review: Snapshot-backed sizes can report a disk override that Daytona ignores |
| `DAYTONA_SNAPSHOT_MEDIUM` | release / build | Unset; size requires a complete resource trio and no DAYTONA_SNAPSHOT | Daytona prepared snapshot for medium cloud computers |
| `DAYTONA_SANDBOX_CPU_MEDIUM` | platform / tuning | No override; without a size snapshot the size requires all three resources and no DAYTONA_SNAPSHOT | CPU cores for image-based medium Daytona cloud computers. Review: Snapshot-backed sizes can report a CPU override that Daytona ignores |
| `DAYTONA_SANDBOX_MEMORY_MEDIUM` | platform / tuning | No override; without a size snapshot the size requires all three resources and no DAYTONA_SNAPSHOT | Memory in GB for image-based medium Daytona cloud computers. Review: Snapshot-backed sizes can report a memory override that Daytona ignores |
| `DAYTONA_SANDBOX_DISK_MEDIUM` | platform / tuning | No override; without a size snapshot the size requires all three resources and no DAYTONA_SNAPSHOT | Disk in GB for image-based medium Daytona cloud computers. Review: Snapshot-backed sizes can report a disk override that Daytona ignores |
| `DAYTONA_SNAPSHOT_LARGE` | release / build | Unset; size requires a complete resource trio and no DAYTONA_SNAPSHOT | Daytona prepared snapshot for large cloud computers |
| `DAYTONA_SANDBOX_CPU_LARGE` | platform / tuning | No override; without a size snapshot the size requires all three resources and no DAYTONA_SNAPSHOT | CPU cores for image-based large Daytona cloud computers. Review: Snapshot-backed sizes can report a CPU override that Daytona ignores |
| `DAYTONA_SANDBOX_MEMORY_LARGE` | platform / tuning | No override; without a size snapshot the size requires all three resources and no DAYTONA_SNAPSHOT | Memory in GB for image-based large Daytona cloud computers. Review: Snapshot-backed sizes can report a memory override that Daytona ignores |
| `DAYTONA_SANDBOX_DISK_LARGE` | platform / tuning | No override; without a size snapshot the size requires all three resources and no DAYTONA_SNAPSHOT | Disk in GB for image-based large Daytona cloud computers. Review: Snapshot-backed sizes can report a disk override that Daytona ignores |

### Database modes and replicas

| Setting | Owner / kind | If omitted | Purpose and caveats |
| --- | --- | --- | --- |
| `DB_MODE` | operator / infrastructure | mysql if DATABASE_URL is set; planetscale otherwise | Select the Den database driver |
| `DATABASE_HOST` | operator / infrastructure | Required in PlanetScale mode, even if DATABASE_URL is set | Set the PlanetScale primary hostname as part of the explicit connection credentials |
| `DATABASE_USERNAME` | operator / infrastructure | Required in PlanetScale mode, even if DATABASE_URL is set | Set the PlanetScale primary login as part of the explicit connection credentials |
| `DATABASE_PASSWORD` | operator / infrastructure | Required in PlanetScale mode, even if DATABASE_URL is set | Set the PlanetScale primary password as part of the explicit connection credentials |
| `DATABASE_READ_USERNAME` | operator / infrastructure | Reads use the primary unless both replica credentials are nonblank | Set the Den read replica login on the primary database host |
| `DATABASE_READ_PASSWORD` | operator / infrastructure | Reads use the primary unless both replica credentials are nonblank | Set the Den read replica password on the primary database host |

### Billing and hosted models

| Setting | Owner / kind | If omitted | Purpose and caveats |
| --- | --- | --- | --- |
| `DEN_PLAN_GATING_ENABLED` | platform / entitlement | Off | Enforce Team or Enterprise tiers for SSO and headless automations, and Enterprise for desktop policies, org controls, analytics, and SCIM. Review: Audit eligibility and seat billing use separate gates |
| `STRIPE_SECRET_KEY` | platform / infrastructure | Stripe API billing and checkout unavailable | Authenticate Den billing to Stripe for checkout, subscriptions, portal, and webhook handling |
| `STRIPE_WEBHOOK_SECRET` | platform / infrastructure | Stripe webhook requests rejected | Verify signatures on Stripe subscription and checkout events |
| `STRIPE_INFERENCE_PRICE_ID` | platform / capability | Inference checkout unavailable | Select the Stripe price for managed inference subscriptions |
| `STRIPE_SEAT_PRICE_ID` | platform / capability | Seat and Team checkout unavailable; seat billing gate off | Select the Stripe seat and Team price and enable the multi-org seat billing gate when the Stripe API key is set. Review: Price wiring also activates the multi-org seat billing gate |
| `STRIPE_OPENWORK_WEB_PRICE_ID` | platform / capability | Paid OpenWork Web checkout unavailable | Select and recognize the Stripe price for paid OpenWork Web access |
| `STRIPE_BILLING_SUCCESS_URL` | platform / infrastructure | Request-origin /dashboard/billing/stripe/checking for models, Web, and plans; legacy seat uses billing cancel URL or request-origin /dashboard/billing, with checkout parameters | Override Stripe checkout success destination or return origin, depending on checkout flow |
| `STRIPE_BILLING_CANCEL_URL` | platform / infrastructure | Request-origin /dashboard/billing or /dashboard/web?stripe_checkout=web&canceled=1 for Web; plans use their own cancel URL | Override Stripe cancellation redirects for inference, legacy seats, and Web; also fallback for legacy seat success base |
| `OPENROUTER_MANAGEMENT_API_KEY` | platform / infrastructure | Managed OpenRouter key provisioning unavailable | Authenticate OpenRouter key management for hosted organization and sandbox models |
| `OPENROUTER_WORKSPACE_ID` | platform / infrastructure | Omit workspace_id from OpenRouter key creation | Assign new hosted organization and sandbox model keys to an OpenRouter workspace |
| `OPENAI_SAFETY_WEBHOOK_SECRET` | platform / infrastructure | OpenAI safety webhook returns HTTP 503 | Verify signed OpenAI warnings and deactivation notices for Free Auto safety cases |
| `OPENAI_SAFETY_READ_KEY` | platform / infrastructure | OpenAI safety case import unavailable | Authenticate case lookups for Free Auto webhook and manual safety case imports |

### Lifecycle email, marketing and compliance

| Setting | Owner / kind | If omitted | Purpose and caveats |
| --- | --- | --- | --- |
| `LIFECYCLE_EMAILS_ENABLED` | operator / capability | Off | Run the scheduled lifecycle email sweep for claim reminders, team nudges, and campaigns |
| `LOOPS_API_KEY` | platform / infrastructure | Unset; no Loops contact sync | Authenticate Loops marketing contact updates after email verification |
| `LOOPS_MARKETING_ENABLED` | platform / capability | Off | Sync verified Den signups to Loops when a key is configured |
| `LINEAR_API_KEY` | platform / infrastructure | Unset; no Linear issue creation or completion | Authenticate Linear issue tracking for organization deletion requests |
| `LINEAR_COMPLIANCE_TEAM_ID` | platform / infrastructure | Unset; no deletion issue is created | Select the Linear team for organization deletion compliance issues |
| `LINEAR_COMPLIANCE_COMPLETED_STATE_ID` | platform / infrastructure | Unset; deletion issues are not moved to a completed state | Select the Linear state used after successful organization deletion |
| `POSTHOG_KEY` | platform / infrastructure | Unset; no Den API product events sent | Identify the PostHog project receiving Den API product events |
| `POSTHOG_HOST` | platform / infrastructure | https://us.i.posthog.com | Set the PostHog ingestion origin for Den API product events |

### Edge and forwarding

| Setting | Owner / kind | If omitted | Purpose and caveats |
| --- | --- | --- | --- |
| `DEN_WEB_CLIENT_IP_SECRET` | operator / infrastructure | Unset; fall back to ordinary client IP resolution | Verify signed client IPs forwarded by Den Web for sign-in and rate limiting. Review: Must match the secret on the Den Web signer |
| `DEN_CORS_HANDLED_BY_EDGE` | operator / infrastructure | Off; API handles CORS | Delegate general and desktop handoff CORS handling to the deployment edge. Review: Edge must preserve approved web origins and Authorization preflights |
| `DEN_BOTID_PROTECTION_ENABLED` | operator / policy | Off | Use BotID to verify login-options and SSO-resolution requests outside dev mode |

### Platform administration

| Setting | Owner / kind | If omitted | Purpose and caveats |
| --- | --- | --- | --- |
| `ADMIN_METRICS_REFRESH_ENABLED` | platform / tuning | On | Refresh Den Admin Control Center metric snapshots in the background |
| `MCP_REGISTRATION_PROBE_ENABLED` | platform / capability | Off | Run scheduled OAuth registration checks for preset MCP providers |
| `MCP_REGISTRATION_PROBE_TRY_REGISTRATION` | platform / policy | Off; scheduled checks only read metadata | Allow scheduled MCP checks to try OAuth client registration when metadata is inconclusive. Review: Can create client registrations at providers that do not support cleanup |
| `DEN_SANDBOX_WORKPLACE_URL` | platform / capability | https://open-workplace-workshop.onrender.com on cloud; unset otherwise | Set the default workshop base URL for sandbox demo connectors |
| `DEN_SANDBOX_GATEWAY_PROVIDER` | platform / capability | openai with a shared sandbox key; otherwise openrouter; unused without a configured sandbox gateway | Select the AI Gateway provider and model catalog for new sandboxes |
| `DEN_SANDBOX_GATEWAY_MODELS` | platform / capability | openai/gpt-6.1-sol,anthropic/claude-sonnet-5.5,deepseek/deepseek-v4.1-flash for openrouter; gpt-6-luna for other providers; none without a configured sandbox gateway | Set the default AI Gateway models offered to new sandboxes |
| `DEN_SANDBOX_GATEWAY_API_KEY` | platform / infrastructure | No shared key; mint per-sandbox keys with OpenRouter management credentials when configured; otherwise no sponsored gateway provider | Authenticate the shared AI Gateway provider for new sandboxes. Review: A shared key takes precedence over per-sandbox keys; DEN_SANDBOX_CREDIT_USD only applies to minted keys |
| `DEN_SANDBOX_CREDIT_USD` | platform / entitlement | 50 USD per minted OpenRouter key; not used in shared-key mode | Set the default spending cap for new sandbox model keys |
| `DEN_WORKSPACE_CREATE_LIMIT` | operator / policy | 3 existing founded workspaces per person absent a matching email or domain rule; enforced only when workspaceCreateLimit is on | Set the deployment fallback cap on workspace creation per person; 0 removes the fallback cap |
| `DEN_WORKSPACE_CREATE_LIMIT_CONTACT` | operator / policy | mailto:team@openworklabs.com | Set the contact link shown when Den rejects workspace creation at the cap |

### Render workers and Vercel DNS

| Setting | Owner / kind | If omitted | Purpose and caveats |
| --- | --- | --- | --- |
| `RENDER_API_KEY` | platform / infrastructure | Required for Render provisioning | Authenticate Den requests to the Render API |
| `RENDER_OWNER_ID` | platform / infrastructure | Required for Render provisioning | Select the Render owner for new worker services |
| `RENDER_WORKER_REPO` | release / build | https://github.com/different-ai/openwork | Select the source repository for Render worker builds |
| `RENDER_WORKER_BRANCH` | release / build | dev | Select the Git branch for Render worker builds |
| `RENDER_WORKER_ROOT_DIR` | release / build | ee/apps/den-worker-runtime | Select the repository directory for Render worker build and start commands |
| `RENDER_WORKER_PLAN` | platform / infrastructure | standard | Select the compute plan for new Render workers |
| `RENDER_WORKER_REGION` | platform / infrastructure | oregon | Select the deployment region for new Render workers |
| `RENDER_WORKER_OPENWORK_VERSION` | release / build | Unpinned openwork-server package | Select the openwork-server package version installed by new Render workers. Review: Omission makes new builds depend on the npm default tag |
| `RENDER_WORKER_NAME_PREFIX` | platform / infrastructure | den-worker | Prefix generated Render worker service names |
| `RENDER_WORKER_PUBLIC_DOMAIN_SUFFIX` | platform / infrastructure | No vanity hostname; use the Render service URL | Set the suffix for Render worker vanity hostnames and the fallback Vercel DNS zone |
| `VERCEL_TOKEN` | platform / infrastructure | Skip Vercel DNS updates; use the Render service URL | Authenticate Vercel CNAME lookups and updates for Render worker vanity hostnames |
| `VERCEL_TEAM_ID` | platform / infrastructure | Use VERCEL_TEAM_SLUG if set; otherwise no team query parameter | Scope Render worker DNS requests to a Vercel team ID |
| `VERCEL_TEAM_SLUG` | platform / infrastructure | Use VERCEL_TEAM_ID if set; otherwise no team query parameter | Scope Render worker DNS requests by Vercel team slug when no team ID is set |
| `VERCEL_DNS_DOMAIN` | platform / infrastructure | Derived from RENDER_WORKER_PUBLIC_DOMAIN_SUFFIX | Select the Vercel DNS zone for Render worker CNAME records |

### Sandbox defaults

| Setting | Owner / kind | If omitted | Purpose and caveats |
| --- | --- | --- | --- |
| `DEN_SANDBOX_BOOKING_URL` | platform / capability | https://openworklabs.com/enterprise#book on cloud; unset otherwise | Set the booking link in the sandbox trial-ended email |

## Compatibility and build

### Legacy names

| Setting | Owner / kind | If omitted | Purpose and caveats |
| --- | --- | --- | --- |
| `BETTER_AUTH_URL` | operator / compatibility | Den web origin derived from DEN_BASE_URL; one is required | Override the Den authentication origin used for sign-in, issuer and trusted origins. Review: Legacy override takes precedence over the DEN_BASE_URL-derived web origin |
| `PROVISIONER_MODE` | operator / compatibility | stub when CLOUD_RUNTIME_PROVIDER is also omitted | Select the cloud worker provisioner via its legacy setting. Alias: CLOUD_RUNTIME_PROVIDER takes precedence |
| `DAYTONA_VOLUME_NAME_PREFIX` | operator / compatibility | DAYTONA_SHARED_VOLUME_NAME or den-daytona-workers | Set the exact shared Daytona worker volume name, not a prefix. Alias: DAYTONA_SHARED_VOLUME_NAME takes precedence |

### Build and development

| Setting | Owner / kind | If omitted | Purpose and caveats |
| --- | --- | --- | --- |
| `OPENWORK_DEV_MODE` | engineering / build | Off | Enable local development behavior including an email outbox and relaxed protections. Review: Enables dev routes and relaxes auth and SCIM protections |
| `DEN_API_VERSION` | release / build | RENDER_GIT_COMMIT if present, otherwise dev | Set the Den API service version label reported by health and build metadata |
| `RENDER_GIT_COMMIT` | platform / build | dev unless DEN_API_VERSION supplies a non-dev value | Supply the Render commit used as the fallback Den API version label |
| `OPENWORK_DAYTONA_ENV_PATH` | engineering / build | Unset | Parse a local Daytona environment file path without loading it. No reader: Parsed path has no runtime consumer; name remains reserved for config blob secrets |

### Test endpoints

| Setting | Owner / kind | If omitted | Purpose and caveats |
| --- | --- | --- | --- |
| `DEN_GOOGLE_OAUTH_AUTHORIZE_URL` | engineering / infrastructure | https://accounts.google.com/o/oauth2/v2/auth | Override the Google Workspace connector OAuth authorization endpoint. Review: Test override is not gated to development |
| `DEN_GOOGLE_OAUTH_TOKEN_URL` | engineering / infrastructure | https://oauth2.googleapis.com/token | Override the Google Workspace connector OAuth token endpoint. Review: Test override is not gated to development |
| `DEN_GOOGLE_OAUTH_USERINFO_URL` | engineering / infrastructure | https://www.googleapis.com/oauth2/v3/userinfo | Override the connected Google account profile lookup endpoint. Review: Test override is not gated to development |
| `DEN_GOOGLE_API_BASE_URL` | engineering / infrastructure | Provider default host varies by Google API | Override Google Workspace connector API hosts for supported actions and connector diagnostics. Review: Test override is not gated to development |
| `DEN_MICROSOFT_OAUTH_AUTHORIZE_URL` | engineering / infrastructure | https://login.microsoftonline.com/{tenantId}/oauth2/v2.0/authorize | Override the Microsoft 365 connector OAuth authorization endpoint template. Review: Test override is not gated to development |
| `DEN_MICROSOFT_OAUTH_TOKEN_URL` | engineering / infrastructure | https://login.microsoftonline.com/{tenantId}/oauth2/v2.0/token | Override the Microsoft 365 connector OAuth token endpoint template. Review: Test override is not gated to development |
| `DEN_MICROSOFT_GRAPH_BASE_URL` | engineering / infrastructure | https://graph.microsoft.com/v1.0 unless a more specific Graph URL is supplied | Override the default Microsoft 365 connector Graph API base URL. Review: Test override is not gated to development |
| `LINEAR_API_BASE` | engineering / infrastructure | https://api.linear.app/graphql | Override the Linear GraphQL endpoint for creating and completing issues. Review: Test override is not gated to development |
| `RENDER_API_BASE` | engineering / infrastructure | https://api.render.com/v1 | Override the Render API base URL for worker provisioning. Review: Test override is not gated to development |
| `VERCEL_API_BASE` | engineering / infrastructure | https://api.vercel.com | Override the Vercel API base URL for worker vanity DNS. Review: Test override is not gated to development |

## Internal tuning

### Worker limits and schedules

| Setting | Owner / kind | If omitted | Purpose and caveats |
| --- | --- | --- | --- |
| `SCIM_MAINTENANCE_INTERVAL_MS` | engineering / tuning | 5 min | SCIM background retry and directory drift reconciliation cadence. Review: Nonpositive or nonfinite values disable the maintenance loop |
| `LIFECYCLE_EMAILS_INTERVAL_MS` | engineering / tuning | 15 min when lifecycle email and delivery are enabled | Lifecycle email reminder and campaign sweep cadence. Review: Nonpositive or nonfinite values also disable the sweep loop |
| `ADMIN_METRICS_FAST_INTERVAL_MS` | engineering / tuning | 5 min | Admin Control Center Pulse metrics refresh cadence |
| `ADMIN_METRICS_HEAVY_INTERVAL_MS` | engineering / tuning | 30 min | Admin Control Center non-Pulse metrics refresh cadence |
| `MCP_REGISTRATION_PROBE_INTERVAL_MS` | engineering / tuning | 24 h when the probe is enabled | MCP OAuth registration probe cadence and minimum interval per issuer |
| `GITHUB_SYNC_WORKER_INTERVAL_MS` | engineering / tuning | 5 s | GitHub connector sync-event queue polling cadence. Review: Nonpositive or nonfinite values disable queue polling |
| `GITHUB_SYNC_RETRY_BASE_MS` | engineering / tuning | 30 s | Base for jittered exponential backoff on GitHub connector sync retries |
| `GITHUB_SYNC_MAX_ATTEMPTS` | engineering / tuning | 5 attempts | GitHub connector sync attempt cap before marking an event failed |
| `GITHUB_RECONCILE_BATCH_SIZE` | engineering / tuning | 25 targets per batch | GitHub connector reconciliation page size for due targets |
| `GITHUB_RECONCILE_MIN_AGE_MS` | engineering / tuning | 6 h | GitHub reconciliation delay before a target is probed again and base for transient retry backoff |
| `GITHUB_RECONCILE_MAX_BATCHES` | engineering / tuning | 20 batches per run | Maximum GitHub connector reconciliation pages processed in one scheduled call |
| `GITHUB_RECONCILE_RUN_BUDGET_MS` | engineering / tuning | 45 s | GitHub connector reconciliation time budget checked between batches |
| `GITHUB_RECONCILE_PROBE_CONCURRENCY` | engineering / tuning | 4 probes per batch | Maximum concurrent GitHub branch-head probes within a reconciliation batch |
| `WORKER_PROVISIONING_RECONCILE_INTERVAL_MS` | engineering / tuning | 60 s | Cloud worker stale-provisioning recovery scan cadence. Review: Nonpositive or nonfinite values disable the reconciliation loop |
| `WORKER_PROVISIONING_RECONCILE_STALE_MS` | engineering / tuning | 3 min | Cloud worker provisioning heartbeat age before recovery can claim the worker. Review: Helm and .env.example set 20 min instead of the Den API fallback |
| `WORKER_PROVISIONING_RECONCILE_BATCH_SIZE` | engineering / tuning | 10 workers per scan | Maximum stale provisioning workers scanned per recovery pass |
| `CLOUD_PROVISION_DEADLINE_MS` | engineering / tuning | 15 min | Cloud worker provisioning and wake or recovery deadline |
| `CLOUD_MATERIALIZATION_FAILURE_COOLDOWN_MS` | engineering / tuning | 2 min | Cooldown before retrying failed model-provider setup for a cloud worker |
| `CLOUD_IDLE_STOP_MINUTES` | engineering / tuning | 30 min | Minimum worker inactivity before cloud idle-stop eligibility checks |
| `CLOUD_IDLE_LOOP_SECONDS` | engineering / tuning | 60 s | Cloud worker idle-stop scan cadence. Review: Nonpositive or nonfinite values disable the idle-stop loop |
| `CLOUD_IDLE_STOP_BATCH_SIZE` | engineering / tuning | 10 workers per scan | Maximum idle cloud workers examined in one stop pass |
| `CLOUD_ACTIVITY_PROBE_TIMEOUT_MS` | engineering / tuning | 10 s | Per-request timeout for probing cloud worker activity |
| `CLOUD_UNREACHABLE_GRACE_MS` | engineering / tuning | 60 s | Cloud worker silence grace period before recovery, also subject to a missed-probe count |
| `CLOUD_STOP_FLUSH_TIMEOUT_MS` | engineering / tuning | 20 s fixed by the runtime orchestrator | Intended timeout for flushing a cloud worker checkpoint before stopping. No reader: Den parses the value but does not pass it to the runtime orchestrator |
| `DEN_AUTOMATIONS_POLL_INTERVAL_MS` | engineering / tuning | 15 s | Den automation scheduler delay between due-run polling cycles |
| `DEN_AUTOMATIONS_BATCH_SIZE` | engineering / tuning | 25, capped by combined concurrency (20 with default pools) | Den automation scheduler batch limit for due, queued, and recovery queries |
| `DEN_AUTOMATIONS_LEASE_MS` | engineering / tuning | 60 s | Den automation run lease duration before stale executor recovery |
| `DEN_AUTOMATIONS_RUN_TIMEOUT_MS` | engineering / tuning | 15 min parsed; execution uses its own limits | Intended automation execution timeout override. No reader: Agent executors use the saved revision runtime |
| `DEN_AUTOMATIONS_RUNNER_CLAIM_DEADLINE_MS` | engineering / tuning | 15 min target, bounded by next occurrence with a 60 s floor | Claim window for scheduled desktop automation occurrences. Review: Docker Compose dev injects 60 s instead of the Den API fallback |
| `RENDER_CUSTOM_DOMAIN_READY_TIMEOUT_MS` | engineering / tuning | 4 min | Render worker custom-domain health wait before falling back to the service URL |
| `RENDER_PROVISION_TIMEOUT_MS` | engineering / tuning | 15 min | Render worker deployment polling deadline for live status |
| `RENDER_HEALTHCHECK_TIMEOUT_MS` | engineering / tuning | 3 min | Render worker service URL health-check polling deadline |
| `RENDER_POLL_INTERVAL_MS` | engineering / tuning | 5 s | Delay between Render deploy-status and worker health checks |
| `DAYTONA_CREATE_TIMEOUT_SECONDS` | engineering / tuning | 300 s | Daytona sandbox creation and startup operation timeout, also used for helper creation |
| `DAYTONA_DELETE_TIMEOUT_SECONDS` | engineering / tuning | 120 s | Daytona sandbox deletion and storage erasure timeout; also the stop fallback |
| `DAYTONA_STOP_TIMEOUT_SECONDS` | engineering / tuning | Derived from DAYTONA_DELETE_TIMEOUT_SECONDS (120 s by default) | Daytona sandbox stop or pause operation timeout |
| `DAYTONA_HEALTHCHECK_TIMEOUT_MS` | engineering / tuning | 5 min | Daytona OpenWork runtime health-check readiness timeout |
| `DEN_CKPT_INTERVAL_SECONDS` | engineering / tuning | 300 s | Daytona runtime interval for flushing changed OpenWork state to a checkpoint |
| `DEN_CKPT_KEEP` | engineering / tuning | 3 checkpoints | Daytona runtime retention count for the newest persisted checkpoints |
| `DEN_AUDIT_PRUNE_BATCH_LIMIT` | engineering / tuning | 0 batches; pruning during usage refresh is off | Maximum batches per retention pruner when refreshing audit usage totals. Review: Gates pruning on usage refresh only; the dedicated prune endpoint has separate limits |

## Other readers

These inputs are read outside `EnvSchema`. Follow a setting to its reader. A wildcard denotes a family, not a literal variable. Shared libraries and dynamically constructed names need separate review.

| Setting | Owner / kind | If omitted | Purpose and caveats |
| --- | --- | --- | --- |
| [`DEN_BIND_HOST`](src/server.ts) | operator / infrastructure | HTTP server default (unspecified host) | Select the interface on which Den listens |
| [`OPENWORK_DEN_DEVELOPMENT_CONDITIONS_REEXEC`](src/main.ts) | engineering / build | Unset | Internal marker for the development-only restart with source imports |
| [`NODE_ENV`](src/routes/org/api-keys.ts) | platform / build | Unset; gateway production checks still apply outside dev mode | Production hides selected API routes from generated docs and tightens gateway validation |
| [`DEN_DEPLOYMENT`](../../../packages/features/src/resolve.ts) | operator / infrastructure | self_hosted | Select the deployment catalog; cloud is for OpenWork Cloud only |
| [`DEN_FEATURE_*`](../../../packages/features/src/resolve.ts) | operator / rollout | No deployment lock; use the feature resolver | Lock one configurable feature to true or false; unsupported locks are ignored |
| [`OPENWORK_IMPORT_*`](src/config-blobs/env-secrets.ts) | operator / infrastructure | No value available to import | Supply a named secret for an explicitly allowlisted self-hosted import |
| [`DATABASE_POOL_CONNECTION_LIMIT`](../../packages/den-db/src/client.ts) | platform / tuning | 10 connections | Cap open connections in the MySQL pool |
| [`DATABASE_POOL_MAX_IDLE`](../../packages/den-db/src/client.ts) | platform / tuning | Derived from the connection limit (5 at the default limit) | Cap idle connections in the MySQL pool |
| [`DATABASE_POOL_IDLE_TIMEOUT_MS`](../../packages/den-db/src/client.ts) | platform / tuning | 60000 ms | Expire idle connections in the MySQL pool |
| [`DATABASE_POOL_QUEUE_LIMIT`](../../packages/den-db/src/client.ts) | platform / tuning | 0 (unlimited) | Cap queued requests in the MySQL pool |
| [`GATEWAY_ENABLED`](../../packages/utils/src/gateway-env.ts) | operator / capability | false; readiness can still probe a configured proxy | Enable gateway deployment checks and routing; requires internal and public origins |
| [`GATEWAY_PUBLIC_BASE_URL`](../../packages/utils/src/gateway-env.ts) | operator / infrastructure | Required with the gateway on; otherwise proxy origin or http://127.0.0.1:8791 | Set the gateway origin reachable by desktop clients |
| [`INFERENCE_PROXY_BASE_URL`](../../packages/utils/src/gateway-env.ts) | operator / compatibility | No legacy proxy override | Supply a legacy proxy origin and candidate desktop models origin. Alias: GATEWAY_PROXY_BASE_URL wins for internal routing only |
| [`INFERENCE_FREE_ENABLED`](../../../packages/types/src/den/inference.ts) | platform / capability | Off | Offer the managed free inference allowance |
| [`INFERENCE_FREE_WEEKLY_BUDGET_USD`](../../../packages/types/src/den/inference.ts) | platform / entitlement | 5 USD | Set the weekly free inference allowance |
| [`INFERENCE_FREE_MODEL_ID`](../../../packages/types/src/den/inference.ts) | platform / policy | openai/gpt-6-luna | Validate the approved free model; other values fail startup |
| [`WORKBOT_FREE_GRANT_SECRET`](../../../packages/free-auto/src/node.ts) | platform / infrastructure | No signing secret | Configure Workbot free grant signing and verification |
| [`DEN_HEADLESS_RUNNER_URL`](../../packages/headless-protocol/src/client.ts) | operator / infrastructure | No headless runner client | Locate the runner; requires DEN_HEADLESS_RUNNER_TOKEN |
| [`DEN_HEADLESS_RUNNER_POLL_INTERVAL_MS`](src/automations/headless-agent-executor.ts) | engineering / tuning | 2000 ms | Set the automation executor polling interval |
| [`DEN_WORKBOT_URL`](src/workbot/config.ts) | operator / infrastructure | No Workbot origin | Locate Workbot for registration and readiness checks |
| [`DEN_HEADLESS_FLEET_STATE_HOST`](src/runner-fleet/config.ts) | platform / infrastructure | No fleet targets | List runner fleet state hosts with optional ports |
| [`DEN_HEADLESS_FLEET_STATE_PORT`](src/runner-fleet/config.ts) | platform / infrastructure | 8081 | Set the default port for fleet targets |
| [`DEN_HEADLESS_FLEET_NODE_MEMORY_MB`](src/runner-fleet/config.ts) | platform / tuning | No node memory estimate | Supply memory per node in MiB for fleet reporting |
| [`DEN_SLACK_ASSISTANT_WORKER_ENABLED`](src/slack-assistant/worker.ts) | platform / capability | On when configured | Set false to stop Slack assistant processing, desktop handoff and cloud coding notices |
| [`DEN_TEAMS_BOT_APP_ID`](src/teams-assistant/config.ts) | operator / capability | Teams assistant unavailable; all six settings required | Identify the Teams bot app |
| [`DEN_TEAMS_BOT_APP_SECRET`](src/teams-assistant/config.ts) | operator / capability | Teams assistant unavailable; all six settings required | Authenticate the Teams bot |
| [`DEN_TEAMS_BOT_TENANT_ID`](src/teams-assistant/config.ts) | operator / capability | Teams assistant unavailable; all six settings required | Select the Entra tenant |
| [`DEN_TEAMS_BOT_ORGANIZATION_ID`](src/teams-assistant/config.ts) | operator / capability | Teams assistant unavailable; all six settings required | Select the Den organization |
| [`DEN_TEAMS_BOT_BINDINGS`](src/teams-assistant/config.ts) | operator / capability | Teams assistant unavailable; all six settings required | Map Teams identities to Den members |
| [`DEN_TEAMS_BOT_REDIS_URL`](src/teams-assistant/config.ts) | operator / capability | Teams assistant unavailable; all six settings required | Connect the bot to Redis |
| [`DEN_ARTIFACT_STORAGE_CELLD_TRANSFER_TOKEN`](src/mcp-app-storage/migration.ts) | platform / compatibility | Migration worker off; both transfer tokens required | Authenticate the source during artifact migration |
| [`DEN_ARTIFACT_STORAGE_WORKERD_TRANSFER_TOKEN`](src/mcp-app-storage/migration.ts) | platform / compatibility | Migration worker off; both transfer tokens required | Authenticate the destination during artifact migration |
| [`GITHUB_CONNECTOR_API_BASE`](src/routes/org/plugin-system/github-app.ts) | engineering / infrastructure | https://api.github.com | Override the GitHub App connector API endpoint |
| [`GITHUB_CONNECTOR_INSTALLATION_BINDINGS`](src/routes/org/plugin-system/github-installation-policy.ts) | operator / policy | No approved installations | Bind GitHub App installations to Den organizations |
| [`DEN_PUBLIC_GITHUB_API_BASE`](src/routes/org/plugin-system/store.ts) | engineering / infrastructure | https://api.github.com | Override the public plugin repository API endpoint |
| [`DEN_PUBLIC_GITHUB_RAW_BASE`](src/routes/org/plugin-system/store.ts) | engineering / infrastructure | https://raw.githubusercontent.com | Override the public plugin file endpoint |
| [`DEN_MANAGED_DEPLOYMENT_AWS_RELEASE`](src/managed-deployments/config.ts) | release / build | Read the four individual fields | Select the published AWS release JSON; requires explicit DEN_API_PUBLIC_URL. Invalid JSON blocks the release instead of falling back |
| [`DEN_MANAGED_DEPLOYMENT_AWS_VERSION`](src/managed-deployments/config.ts) | release / compatibility | Required without DEN_MANAGED_DEPLOYMENT_AWS_RELEASE | Supply the legacy AWS version |
| [`DEN_MANAGED_DEPLOYMENT_AWS_TEMPLATE_URL`](src/managed-deployments/config.ts) | release / compatibility | Required without DEN_MANAGED_DEPLOYMENT_AWS_RELEASE | Supply the legacy AWS installer template URL |
| [`DEN_MANAGED_DEPLOYMENT_AWS_BUNDLE_URL`](src/managed-deployments/config.ts) | release / compatibility | Required without DEN_MANAGED_DEPLOYMENT_AWS_RELEASE | Supply the legacy AWS bundle URL |
| [`DEN_MANAGED_DEPLOYMENT_AWS_BUNDLE_SHA256`](src/managed-deployments/config.ts) | release / compatibility | Required without DEN_MANAGED_DEPLOYMENT_AWS_RELEASE | Supply the legacy AWS bundle digest |
| [`DEN_MANAGED_DEPLOYMENT_GCP_RELEASE`](src/managed-deployments/config.ts) | release / build | Read the four individual fields | Select the published GCP release JSON; requires explicit DEN_API_PUBLIC_URL. Invalid JSON blocks the release instead of falling back |
| [`DEN_MANAGED_DEPLOYMENT_GCP_VERSION`](src/managed-deployments/config.ts) | release / compatibility | Required without DEN_MANAGED_DEPLOYMENT_GCP_RELEASE | Supply the legacy GCP version |
| [`DEN_MANAGED_DEPLOYMENT_GCP_TEMPLATE_URL`](src/managed-deployments/config.ts) | release / compatibility | Required without DEN_MANAGED_DEPLOYMENT_GCP_RELEASE | Supply the legacy GCP installer template URL |
| [`DEN_MANAGED_DEPLOYMENT_GCP_BUNDLE_URL`](src/managed-deployments/config.ts) | release / compatibility | Required without DEN_MANAGED_DEPLOYMENT_GCP_RELEASE | Supply the legacy GCP bundle URL |
| [`DEN_MANAGED_DEPLOYMENT_GCP_BUNDLE_SHA256`](src/managed-deployments/config.ts) | release / compatibility | Required without DEN_MANAGED_DEPLOYMENT_GCP_RELEASE | Supply the legacy GCP bundle digest |
| [`OTEL_SERVICE_NAME`](src/observability/config.ts) | platform / infrastructure | den-api | Name the service in telemetry |
| [`DEN_OBSERVABILITY_BACKEND`](../../packages/utils/src/observability.ts) | operator / capability | none | Select none, otel or sentry for telemetry |
| [`OTEL_EXPORTER_OTLP_ENDPOINT`](../../packages/utils/src/observability.ts) | platform / infrastructure | Each active OTLP signal needs its own endpoint | Set the base URL for telemetry exports |
| [`OTEL_EXPORTER_OTLP_PROTOCOL`](../../packages/utils/src/observability.ts) | platform / infrastructure | http/protobuf | Set the shared OTLP protocol |
| [`OTEL_TRACES_EXPORTER`](../../packages/utils/src/observability.ts) | platform / infrastructure | otlp | Select otlp or none for traces |
| [`OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`](../../packages/utils/src/observability.ts) | platform / infrastructure | Base endpoint with signal path if configured | Override the exact traces endpoint |
| [`OTEL_EXPORTER_OTLP_TRACES_PROTOCOL`](../../packages/utils/src/observability.ts) | platform / infrastructure | Shared OTLP protocol | Override the protocol for traces |
| [`OTEL_METRICS_EXPORTER`](../../packages/utils/src/observability.ts) | platform / infrastructure | otlp | Select otlp or none for metrics |
| [`OTEL_EXPORTER_OTLP_METRICS_ENDPOINT`](../../packages/utils/src/observability.ts) | platform / infrastructure | Base endpoint with signal path if configured | Override the exact metrics endpoint |
| [`OTEL_EXPORTER_OTLP_METRICS_PROTOCOL`](../../packages/utils/src/observability.ts) | platform / infrastructure | Shared OTLP protocol | Override the protocol for metrics |
| [`OTEL_LOGS_EXPORTER`](../../packages/utils/src/observability.ts) | platform / infrastructure | otlp | Select otlp or none for logs |
| [`OTEL_EXPORTER_OTLP_LOGS_ENDPOINT`](../../packages/utils/src/observability.ts) | platform / infrastructure | Base endpoint with signal path if configured | Override the exact logs endpoint |
| [`OTEL_EXPORTER_OTLP_LOGS_PROTOCOL`](../../packages/utils/src/observability.ts) | platform / infrastructure | Shared OTLP protocol | Override the protocol for logs |
| [`OTEL_TRACES_SAMPLER`](../../packages/utils/src/observability.ts) | platform / tuning | parentbased_always_on | Select the trace sampler |
| [`OTEL_TRACES_SAMPLER_ARG`](../../packages/utils/src/observability.ts) | platform / tuning | 1 for ratio samplers; otherwise unset | Set the sample fraction for ratio samplers |
| [`SENTRY_DSN`](../../packages/utils/src/observability.ts) | platform / infrastructure | Required with the Sentry backend | Route events to Sentry |
| [`SENTRY_TRACES_SAMPLE_RATE`](../../packages/utils/src/observability.ts) | platform / tuning | 0.01 | Set the fraction of traces sent to Sentry |
| [`SENTRY_ORG`](../../packages/utils/src/observability.ts) | release / build | Unset in Den | Supply the Sentry organization label or build setting |
| [`SENTRY_PROJECT`](../../packages/utils/src/observability.ts) | release / build | Unset in Den | Supply the Sentry project label or build setting |
| [`SENTRY_URL`](../../packages/utils/src/observability.ts) | release / build | Unset in Den | Supply the Sentry server URL label or build setting |
| [`SENTRY_RELEASE`](../../packages/utils/src/observability.ts) | release / build | Unset in Den | Supply the Sentry release label or build setting |
| [`SENTRY_ENVIRONMENT`](../../packages/utils/src/observability.ts) | release / build | Unset in Den | Supply the Sentry environment label or build setting |
| [`SENTRY_DIST`](../../packages/utils/src/observability.ts) | release / build | Unset in Den | Supply the Sentry distribution label or build setting |
| [`SENTRY_AUTH_TOKEN`](../../packages/utils/src/observability.ts) | release / build | No upload credential | Build only: authenticate source map uploads; Den records presence for redaction, not the value |
| [`SENTRY_LOG_LEVEL`](src/observability/runtime.ts) | platform / tuning | warn | Set the minimum Sentry log severity |
| [`SENTRY_DEBUG_ORG_IDS`](src/observability/scim-diagnostics.ts) | engineering / tuning | No debug organizations | Limit temporary SCIM diagnostics to listed organizations |
| [`SENTRY_DEBUG_ORGS_EXPIRES_AT`](src/observability/scim-diagnostics.ts) | engineering / tuning | Temporary diagnostics off | Expire the SCIM diagnostic allowlist |
| [`OPENWORK_MCP_APP_TIMINGS`](src/mcp/app-server.ts) | engineering / tuning | Off | Set to 1 for MCP app request timings |
| [`DEN_MCP_TEST_ACCESS_TOKEN_EXPIRES_IN_SECONDS`](src/mcp/token-lifetime.ts) | engineering / tuning | 2700 seconds | Shorten the MCP access token lifetime in development only |
| [`OPENWORK_CODE_TEST_MAX_WAIT_MS`](src/cloud-coding/helper/openwork-code-source.ts) | engineering / tuning | Caller timeout; no additional cap | Cap the cloud coding helper wait in tests |
