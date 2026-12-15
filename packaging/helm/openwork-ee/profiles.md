# Choose a starting configuration

If people work on laptops and hosted processing meets your requirements, start with Desktop and OpenWork Cloud. You do not need to operate a cluster. If you already run Den, keep your current values and check organization policy before installing more services.

## Fresh self-hosted installs

| Need | Start with | What this chart adds |
| --- | --- | --- |
| Centrally managed model access | [Standard](examples/values.standard.yaml) | Den API, Den Web and AI Gateway |
| Core Den without a chart-managed model endpoint | [Minimal](examples/values.minimal.yaml) | Den API and Den Web |

Both profiles assume an existing cluster, HTTPS routing and external MySQL. Neither installs a runner, Workbot or sandbox provider by default. Desktop Automations do not need a hosted runner. The organization can still disallow them. For unattended tasks, first check whether the inputs are reachable without the laptop. Add the [runner](companions.md) only if needed. Browser Workbot is a separate option.

1. Unpack the trusted, versioned chart and copy **one** profile from its `examples/` directory. Replace the example owner and addresses. Set `config.public.bootstrapAdminEmails` separately only when platform admin access is intended. Do not put credentials in values.
2. Create the referenced Secret in the target namespace **before** the migration hook. Provide `DATABASE_URL` for MySQL over verified TLS, distinct `BETTER_AUTH_SECRET` and `DEN_DB_ENCRYPTION_KEY` values of at least 32 characters, and a private `DEN_INITIAL_ADMIN_BOOTSTRAP_CODE` for initial setup. Preserve existing keys. See [migration requirements](README.md#migration-tcp-configuration) and [first admin](../../../packages/docs/self-host/deploy-to-your-cloud/first-administrator.mdx).
3. Route the public Web and API origins to the Den services. If `webOrigin` is `https://work.example.org`, plan for `https://api.work.example.org` unless you explicitly override `apiOrigin`. Standard also needs a separate desktop-reachable HTTPS origin routed to the release's `-inference` Service on port 8791 by default. The bundled Web/API ingress does not route the Gateway. For Standard, use `inference.ingress` or `inference.httpRoute` for public AI Gateway routing and set `httpRoute.enabled: true` if exposing Den through Gateway API. The chart derives the internal URL from the actual Service name and port. Management and webhook tokens stay opt-in. No model or grant is created.
4. Review the chart configuration. With Helm 3.13+ or 4, run this from the unpacked chart with your chosen values file. Keep the full Helm output private. `--dry-run=client` does not check cluster resources. `jq -e` fails if the selected chart did not emit a report.

```bash
set -o pipefail
helm install openwork . --namespace openwork -f ./site.yaml --dry-run=client -o json |
  jq -er '.info.notes | split("\n")[] | select(startswith("OPENWORK_PROFILE_JSON=")) | ltrimstr("OPENWORK_PROFILE_JSON=") | fromjson'
```

The five entries cover chart-managed services, not organization grants, paid entitlements, live health or manually installed components. `runner_missing` means this chart does not provision a runner. `runtime_off` blocks both automation modes. `desktop_off` does not by itself disable the Cloud runtime. `provider_configured` means the runner has a computer provider configured, not that members can start computers. Only the JSON line is intended for a support handoff. Review it before sharing.

5. Follow the [chart install guide](README.md) with the reviewed file. Confirm the migration completed and check API `/ready` and Web `/api/ready`. Sign in as an ordinary member. For Standard, configure a provider and grant a test model in AI Gateway, then send a synthetic request and verify a non-granted model is unavailable. Check the desktop sign-in and an approved connector read. Never promote on a render alone.

## Existing releases

`installationProfile` is optional. **Do not add it as part of a routine upgrade.** Without it the current Gateway and legacy `inference` switches retain their behavior. An older chart may ignore the field entirely. Profiles cannot be combined with a legacy enabled inference service, conflicting enablement or custom proxy destinations. For those setups use the existing explicit controls. Never remove a working legacy path just to select a profile.

Before a deliberate conversion, render the current and target chart with the same release name and namespace. Review workload identities, routing, Secret references, image digests, migration requirements and a tested recovery plan. One writer should own the release. Compare representative member access before and after. Helm rollback does not restore a database.

## Terraform and GCP rehearsal

The profile names above are Helm inputs, not Terraform variables or Differently sizing profiles. For direct AWS ECS, Azure Container Apps and GCP Cloud Run modules use `ai_gateway_enabled`, `ai_gateway_domain_name` and a release-matched digest-pinned `ai_gateway_image`. Supply Den image pins using each module's own interface. For `openwork-self-host`, use its existing Gateway options, not a second Helm profile overlay. Managed installers have separate support boundaries.

For a Cloud Run rehearsal, see the [module guide](../../../infra/terraform/modules/openwork-gcp-cloud-run/README.md). Cloud Run forces the Automations runtime off. Do not claim Desktop or hosted execution parity. The [Gateway mock suite](../../../infra/terraform/modules/openwork-gcp-cloud-run/tests/ai_gateway.tftest.hcl) checks disabled, enabled, invalid and transition cases without a cloud account. For chart-specific qualification use GKE instead: run both fresh profiles in separate namespaces, then an unprofiled upgrade with retained external secrets. Verify TLS, database connectivity, workload image identities, model access, preservation of the prior Gateway choice and recovery. Use only approved disposable resources with a budget, expiry and verified cleanup. No cloud apply is required for the offline profile checks.
