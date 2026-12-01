# Differently for Workbot pilot

## Compatibility record

OpenWork baseline: `different-ai/openwork:dev` at `a497a2237b`.

| Differently contract | Evidence in OpenWork | Before enabling |
| --- | --- | --- |
| Published prerelease `v0.1.0-rc.1` at `ee8cdffa6c3ba1d4394f7e095f3996f6c577d2e7` | Adapter fixtures cover template and pool inventory, project-scoped create replay using the same idempotency key, and the port response with a URL and no expiration. | Verify live project scope and permission refusals. Check that the chosen template boots the OpenWork guest on the requested pool and that its native browser endpoint is usable. |
| Checkout `7cd70bab7afcbb72ef561219d0abb3eaaccd1fed` | Adapter fixtures cover the optional gateway port request and expiring response. The newer contract also exposes placement preview and grant revocation. | Verify an authenticated Workbot WebSocket reaches the guest through the gateway, and reopening obtains a usable grant after expiration. |

During onboarding, the pool inventory confirms the selected template has a candidate that advertises the needed capabilities. Differently evaluates placement, quota and authorization on create. The adapter sends the required capabilities on create so a policy change between checks cannot route the request to a pool that lacks them.

## Pilot runbook

Keep the pilot disabled until OpenWork has organization-scoped connection settings, credentials handled server-side, persistent computer backend bindings, and rollout enforcement in the server, runner, and UI. Existing `sandboxGateway` references are retired rollout data or belong to other sandbox features.

1. Prepare an approved Linux Workbot template with the desktop guest on each intended pool. Bind a project-scoped key to one pilot organization and scope it to the required operations. Use separate projects and keys for Cloud and self-hosted proof.
2. For Cloud, configure the connection as the operator for a test organization. For self-hosted, configure it as the installation administrator. Verify discovery and select the approved template before enabling new launches.
3. Start computers from the Workbot UI against Azure and GCP. Record the selected backend, sandbox ID, and placement. Open a browser view, let the grant expire, and reopen the same sandbox. Restart the runner and verify it keeps the same sandbox ID and backend.
4. Drop the first successful create response and verify OpenWork retries with the same idempotency key and observes one sandbox. Test quota, placement, and permission refusals and verify the user sees an actionable error.
5. Disable the rollout and verify new Differently launches are denied. Verify existing computers can be reopened and removed through their recorded connection, including after a runner restart. Exercise a second organization and verify it cannot use the first organization's connection or computer identifiers.
6. Record the Differently release or commit for each run, the pool, and the outcome. Keep credentials and browser grant URLs out of evidence. Track Den worker compatibility independently.

The Cloud and self-hosted pilot steps still require OpenWork integration and live verification.
