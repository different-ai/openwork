# Workerd cell host

`workerdCellHost` · Cloud only · off by default · author: `benjaminshafii`

Den can place a new artifact database on a second HTTP host. Configure `DEN_ARTIFACT_STORAGE_WORKERD_URL` (its app listener), `DEN_ARTIFACT_STORAGE_WORKERD_TOKEN` (its bearer), and `DEN_ARTIFACT_STORAGE_WORKERD_SINCE` (the placement cutoff, an ISO 8601 instant with `Z` or a numeric offset). Supply all three or none. The primary backend must be available and its URL must differ. Configuration alone does not enable placement. Without a second host, even an enabled organization uses the primary.

## Start a rollout

1. Upgrade **every** Den process, including delete retry jobs, before enabling placement. Older versions remove the binding when an artifact is deleted. Do not bring those versions back after starting the rollout.
2. In a later deployment, add all three settings to every Den replica. Choose `DEN_ARTIFACT_STORAGE_WORKERD_SINCE` after the upgrade and after the latest creation time of any pre-upgrade artifact. Unbound artifacts created before the cutoff or in the same second always use the primary, regardless of the flag. Never move the cutoff earlier: an old Den replica could have deleted a binding for one of those IDs. Moving it later only narrows eligibility for unbound artifacts; existing bindings do not change.
3. Enable the feature for the organization. On the first insert with no binding, Den checks the organization's setting against the primary database. It bypasses the feature cache, so a lookup starting after an admin change commits sees that change without a TTL delay. A member override cannot choose the host for shared data. A failed lookup fails the write.

A claim binds the artifact ID to one host for the life of its organization. The database may still be empty if the first write fails. Reads, writes, exports and deletion use the recorded host. Deleting an artifact clears its data but retains the binding, so restoring it does not re-place it. Deleting the organization releases bindings after their host confirms deletion; a failed delete remains pending for retry. Nothing is backfilled or moved automatically.

Turning the organization setting off, or using the deployment kill switch, stops new workerd placements. A first insert that already checked eligibility may finish. Concurrent inserts follow the winning registry row. Workerd databases remain available while that host stays configured and reachable. Removing its configuration makes them unavailable, not empty on the primary. Reconfigure the same host to restore access.

## Try it and observe it

Use a local Cloud-mode Den with artifact storage enabled, the primary storage backend configured, and a separate worker started with `pnpm --filter @openwork-ee/artifact-storage-cell dev:workerd`. Set the three workerd variables in Den (see the [worker runbook](../../../ee/apps/artifact-storage-cell/README.md#run-on-workerd)), restart Den, then follow the rollout steps above. Create a new artifact with a collection and insert a row. Turn the flag off, read that row from another member with access, then save a row in a different new artifact. Look for `mcp_app_storage_placed` with organization ID, artifact ID and backend kind. Existing reads should not emit new placement events. Watch `mcp_app_storage_eligibility_failed`, `artifact_storage_backend_unavailable`, `mcp_app_storage_backend_mismatch`, `mcp_app_storage_failed` and `mcp_app_storage_delete_failed`. Placement is organization-owned, so it is not counted as a member's feature use.

## Limits and rollback

Changing a flag never moves or re-places an artifact that has saved data. To move bound databases back, stop traffic and delete retries, drain requests, fence both fleets, inventory the cells, copy them with `cell-transfer` and verify their digests. Change the matching registry rows in the same fenced window before resuming traffic. There is no tool that changes those rows. This operator procedure has not been automated or rehearsed for this placement. Repointing the primary URL instead is a fleet-wide cutover, not an organization rollback.

The host binding prevents writes from splitting across hosts. It does not identify an individual lifetime of a restored artifact. A stale write can reappear on the **same** host after deletion: Den checks the row only after a write returns (`ee/apps/den-api/src/mcp-app-storage/service.ts:305–312`, `writeAndRecord`); the worker deletes all data and accepts later writes to the same address (`ee/apps/artifact-storage-cell/src/index.ts:82,108–113,144–161`).

The flag does not route the headless runner. A person's conversations share their owner cell, and cells call each other within one fleet. Den has no per-person placement record; absence from the session index does not prove an empty host. Both Den and Workbot call the runner, and the runner calls back into Den. That would require placement and routing in both services, not a per-conversation switch.
