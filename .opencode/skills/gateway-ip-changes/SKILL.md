---
name: gateway-ip-changes
description: Check hosted AI Gateway outbound IP drift, prepare a CIDR rotation, or preview and send approved network notices to affected organizations. Use for allowlist changes, regional expansion and emergency address changes.
---

# Change Cloud Gateway outbound addresses

Default to read-only verification. Publishing a list, sending a notice, provisioning addresses and moving traffic are separate approvals. Keep organization IDs, addresses of recipients and delivery records out of public work.

## Check what changed

Run `node scripts/gateway-ips.mjs` from the root. With authorized Render read access injected into the process, add `--live` to compare the dedicated assignment and deployed JSON. The daily Gateway IP list workflow fails on drift. Have the on-call owner subscribe to workflow failures. Distinguish an unavailable API or pending deployment from an actual routing change. Never publish unexpected addresses automatically.

Compare the provider assignment with outbound observations from each running Gateway replica and active region. Check a fresh role assumption and inference from an approved test account. Scaling inside the existing environment normally needs no notice. A new region needs coverage in the live check before traffic can move there.

## Prepare a rotation

1. Identify who operates the change, the effective UTC date, all applications sharing the route and the rollback window. Stage new addresses separately: a new Render set can route immediately and two sets cannot cover the same environment and region. Preserve the old path until verified.
2. Edit `ee/apps/landing/public/ips.json`. Keep `ipv4` active, `retiring` within active and `upcoming` separate. Update `updated_at` and the dated history in `packages/docs/start-here/outbound-network-access.mdx`. Run `node scripts/gateway-ips.mjs --write` and `node --test scripts/gateway-ips.test.mjs`. Review the diff. Verify the public page and feed after release before notifying anyone.
3. Work from a privately reviewed list of affected organizations with active Gateway providers. Include all affected routes when allowlist use is unknown. Check rollout and coverage with support. Escalate missing contacts or disabled organizations for manual outreach. Do not turn a feature on to expand the audience.

## Preview and deliver

Target 30 days for planned changes. Use `week` and `day` reminders at seven days and one day before cutover. Use `emergency` promptly for unplanned changes. These are operator steps, not automatic sends. Use the same effective date for each phase.

In an approved Den Cloud operator environment, run the following with the real date and phase. Repeat `--org` for each affected organization. Omit `--send` for preview.

```sh
pnpm --dir ee/apps/den-api exec tsx --conditions=development scripts/gateway-ip-notice.ts --org "$ORG_ID" --date "$UTC_DATE" --phase planned
```

Review the subject, copy, recipient count, scope and published IPs. Only after explicit approval of this audience and phase, repeat with `--send "$PREVIEW_ID"`. A changed audience requires a new preview. Messages go individually, once per address, phase and date. Reconcile skipped, failed and pending entries in the delivery ledger against provider receipts. Provider acceptance is not proof of inbox delivery. Never retry an uncertain send or invent a date to bypass deduplication.

## Close the change

After approved cutover, verify actual sources and provider access before removing addresses. On failure restore the last verified route while both lists remain allowed. Update the feed, docs and history to reflect actual routing, run the live check again and send the approved `complete` notice. Report active ranges, effective date, counts, unresolved failures and rollback status without disclosing contact details.
