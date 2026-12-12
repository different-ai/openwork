# Rehearse a parallel move to on-prem Helm

Keep production on the source. This rehearsal does not switch DNS, fleet config, IdP assignments, webhooks, or schedules. Assign a release lead, DBA, identity admin, and an owner for acceptance. Agree on the scope, maximum downtime and acceptable data loss before rehearsing.

## 1. Isolate the destination

- Pin the [Helm chart and images](../../packaging/helm/openwork-ee/README.md). Use a separate release, MySQL 8-compatible database, HTTPS hostnames, and secret references. Verify the cluster context, database endpoint, registry access, TLS, and migration Job before exposing the app to test users.
- Restrict access to the rehearsal cohort. Fence live integrations before startup: no production runner, webhook delivery, SMTP, source sync, proactive agent, or other outbound writes. Use test accounts, credentials, and endpoints only for the checks that need them. A restored database can contain enabled jobs and live credentials.
- Record pinned versions, baseline inventory, allowed exclusions with owners, backup reference and timestamp, and who can call a stop. Keep exports, dumps, plan details, and secret values out of Git, logs, and shared evidence.

## 2. Choose one transfer path

| Path | Use it for | Rehearsal |
| --- | --- | --- |
| Database restore | A compatible, whole self-hosted Den installation you own and are authorized to copy. Not a way to extract one organization from a shared Cloud database. | Restore a verified, encrypted MySQL backup to the isolated database, preserving schema and migration history. Supply the matching `DEN_DB_ENCRYPTION_KEY` securely. Match the source release first, then rehearse the supported upgrade; the Helm migration hook runs before the app rollouts. Fence all old writers before any migration that requires it. Back up and restore any required external storage separately; MySQL alone does not cover it. |
| Organization configuration | Cloud → self-hosted, or a policy-approved copy of supported configuration into a fresh target organization. | Use Den **Settings → Config → Export** on source and **Import** on target. Keep existing items (merge), leave auto-apply and invitation emails off, and review the change request before approving and applying. A config export is not a database backup. |

For the config path, read the [supported areas and exclusions](../../packages/docs/self-host/export-import-configuration.mdx#areas) for the pinned releases. Check the export's `omitted` list and confirm the intended areas are present. Review mappings, references, skips, and warnings; resolve secret placeholders using target values through the supported write-only flow. Do not approve unresolved or unexpected changes. Check the item-level apply report, not just the top-level status.

Credentials, sign-ins, sessions, history, and billing do not move through Config. Recreate the required credentials and integrations and reconnect accounts on the target. Eligible standalone scheduled Desktop Automations arrive paused with no next run; the owner must already have joined with the same email, and provider and audience must be ready. Re-import after fixing prerequisites for skipped items. Do not edit or enable imported schedules during the rehearsal. Cloud or event-triggered automations and run history are not carried by this path; record them as exclusions or separate follow-up work.

## 3. Verify identity and access

- On a fresh target, keep public signup off and use the [private first-admin setup](../../packages/docs/self-host/deploy-to-your-cloud/first-administrator.mdx). Config matches people by email; missing people get pending invitations, not active accounts, and source ownership does not transfer. Where SCIM manages people and teams, provision and verify the pilot roster at the IdP; recreate SCIM credentials and check direct grants separately.
- Configure target-specific SSO and OAuth callback URLs. Verify the target domain, test SSO with an admin and a non-admin in clean browser profiles, then enforce it. In single-org mode, enabling a domain-verified SSO connection blocks password sign-in even for owners. Keep a fresh `sso.manage` session and rehearse the documented recovery route first; `/setup` is not a break-glass path.

## 4. Acceptance and recovery

- Require a successful migration Job, Den web `/api/ready` and API `/ready` over trusted HTTPS, and fresh web and Enterprise Desktop sign-ins. As a pilot member, run one allowed model request and one safe connector read; verify a user outside the grant is denied.
- Compare stable source and target inventory keys, ownership, visibility, and agreed exclusions. Verify every in-scope target automation is paused and has no pending execution; confirm no live outbound effects occurred. Record pass/fail, the config apply report reference (if used), and measured restore/cutover timings. An unexplained difference is a no-go.
- On a failed or stale config apply, keep the target fenced. Read the report, identify changes already written, fix the cause, and re-plan/re-approve. **Restore previous config** is a reviewed change request and cannot undo sent mail, revoked sign-ins, or credential changes. For a bad DB restore or upgrade, recover to a known-good backup with matching keys and compatible images; Helm rollback does not roll back MySQL.
- For a later approved cutover, freeze source writes, record the final backup or export and delta, repeat the checks, then switch traffic and enable only approved jobs on one side. If aborting before target writes, keep or return traffic to the source. After target writes, fence both sides and reconcile the delta before reopening either; do not assume two installations can merge state.
