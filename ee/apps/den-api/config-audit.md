# Den API configuration ownership audit

**Start with five inputs, not the full catalog.** The [minimal MySQL installation](test/fixtures/env-parity/snapshots.ts) supplies a public origin, a database URL, two independent secrets and an administrator email. The email seeds the allowlist; private code-based setup also needs a code. A single organization and self-hosted deployment are the defaults. [See the reference](env-reference.md#core) before copying overrides from a hosted environment.

## What the inventory counts

At review, [the schema](src/env-schema.ts) had 258 inputs: 12 core, 95 optional, 94 hosted, 17 compatibility/build and 40 internal tuning. These are installation groups, not requirements. For example, `DB_MODE` lives under hosted services but also selects the driver for self-hosted databases. MySQL needs `DATABASE_URL`; explicit PlanetScale mode requires all three primary credentials even when a URL is present.

The [other readers](env-reference.md#other-readers) add 74 named inputs and two families: feature locks and allowlisted import secrets. These include internal markers, test overrides and build metadata, not 76 more installation steps. Each name links to a reader. This scope excludes other services' own configuration, implicit SDK and Node settings, and arbitrary environment values passed through to children.

## What to review first

Eight settings have a parsed value in [env.ts](src/env.ts) but no downstream Den API use was found. Check deployment templates, other processes and upgrade compatibility before deprecating any of them. A chart entry or a parity snapshot alone does not demonstrate runtime use.

| Candidate | Evidence and next decision |
| --- | --- |
| `DEN_MARKETING_URL`, `OPENWORK_INSTALLER_CACHE_DIR` | The exported fields are `marketingUrl` and `installerCacheDir`. No consumer surfaced in the API, including [desktop release selection](src/desktop-releases.ts). Check older installers first. |
| `GITHUB_CONNECTOR_APP_CLIENT_ID`, `GITHUB_CONNECTOR_APP_CLIENT_SECRET` | The [connector](src/routes/org/plugin-system/github-app.ts) takes the app ID and private key; the [webhook](src/routes/webhooks/github.ts) takes the signing secret. Check [chart wiring](../../../packaging/helm/openwork-ee/values.yaml) before retiring the OAuth pair. Keep the separate sign-in and cloud coding credentials. |
| `DAYTONA_OPENCODE_PORT`, `OPENWORK_DAYTONA_ENV_PATH` | No downstream read of `daytona.opencodePort` or `daytona.envPath` surfaced. The [chart](../../../packaging/helm/openwork-ee/templates/configmap.yaml) still emits the port. The [import allowlist](src/config-blobs/env-secrets.ts) reserves the path name. Preserve that restriction. |
| `CLOUD_STOP_FLUSH_TIMEOUT_MS`, `DEN_AUTOMATIONS_RUN_TIMEOUT_MS` | The [orchestrator](../../packages/cloud-runtime/src/orchestrator/orchestrator.ts) has its own 20-second fallback. [Automation execution](src/automations/service.ts) uses the saved revision's maximum runtime. Decide whether to retire the overrides rather than silently connecting them to live deadlines. |

## Overlap is not equivalence

- **Aliases:** `CLOUD_RUNTIME_PROVIDER` wins over `PROVISIONER_MODE`; `DAYTONA_SHARED_VOLUME_NAME` wins over `DAYTONA_VOLUME_NAME_PREFIX`. Check old deployment manifests for the fallback names. The [gateway](../../packages/utils/src/gateway-env.ts) still considers `INFERENCE_PROXY_BASE_URL` for desktop model discovery even when the internal origin is explicit. The [artifact drain](src/mcp-app-storage/config.ts) checks matching `CELL_*` and `CELLD_*` settings. Keep those until the migration is complete.
- **Email:** [Transactional delivery](../../../packages/email/src/transport.ts) prefers `EMAIL_URL`, then `SMTP_HOST`, then `RESEND_API_KEY`. The [lifecycle check](src/lifecycle-emails/ledger.ts) still requires a legacy transport outside development. Test URL-only delivery there before consolidating settings.
- **Runtime versus visibility:** `DEN_AUTOMATIONS_ENABLED` supplies the default for `DEN_AUTOMATIONS_RUNTIME_ENABLED`. The runtime can stay on with desktop automations off, but not the reverse. Likewise, audit capture and visibility are separate from audit eligibility.
- **Product decisions:** Use the [feature registry](../../../packages/features/src/registry.ts) for gradual releases, not another environment toggle. At review there were 61 definitions and 286 retired names, not 347 configurable features. For configurable features, a kill takes priority over an installation lock, then member and organization choices, then the rollout default. See the [resolver](../../../packages/features/src/resolve.ts).
- **Commercial decisions:** The [six entitlement checks](src/entitlements.ts) are not feature flags. `DEN_PLAN_GATING_ENABLED` does not control audit eligibility or [seat billing](src/organization-plan.ts). Grandfathered self-hosted Enterprise audit access is independent of the installation-wide audit grant. Don't merge these controls based on their names.

## Keeping it current

[Metadata](env-reference.json) is documentation, not runtime configuration. `schema` groups rows by installation group and topic; `otherReaders` groups rows by source path. `apply` describes when changes take effect. Owners are operating roles, not permissions. For agents, start with `name`, `owner`, `category`, `omitted` and `purpose`; inspect `note` for caveats.

The [reference check](test/env-reference.test.ts) verifies schema coverage, classification, scalar schema defaults, literal environment reads, active example entries and generated text. The [parity check](test/env-prod-parity.test.ts) exercises the actual parser for five installation shapes. Changes to derived defaults, computed names, new shared helpers and downstream use still need human review. No check infers business intent from a variable name.
