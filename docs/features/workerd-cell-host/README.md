# Migrate artifact storage to workerd

The cloud organization flag `workerdCellHost` is off by default. An organization opt-in lets Den place eligible new artifact databases on workerd and schedules its existing celld databases for migration. The committed organization setting is the durable request. A background loop reconciles it with Den's registry on startup and while serving. A member override cannot move shared data. A deployment kill switch or disabling the organization pauses new moves. An already claimed artifact finishes its handoff or returns to celld. Enabling the organization again resumes pending work.

## Configure both fleets

1. Apply the Den database migration and upgrade all Den replicas, including delete-retry workers, before enabling the feature. Older replicas lack durable host bindings. Deploy the artifact worker from this version on both fleets. Each needs its own storage bearer and a distinct 32+ character `CELL_TRANSFER_TOKEN`. The celld artifact deployment workflow reads the optional environment secret `CELLD_ARTIFACT_TRANSFER_TOKEN`. Provision and deploy the workerd artifact fleet with the [artifact worker commands](../../../ee/apps/artifact-storage-cell/README.md).
2. Keep the existing primary celld endpoint. Set `DEN_ARTIFACT_STORAGE_WORKERD_URL`, `DEN_ARTIFACT_STORAGE_WORKERD_TOKEN`, and `DEN_ARTIFACT_STORAGE_WORKERD_SINCE` on every Den replica. Choose an ISO instant after upgrading all replicas and after the last pre-upgrade artifact creation time. Keep the cutoff stable. Set `DEN_ARTIFACT_STORAGE_CELLD_TRANSFER_TOKEN` and `DEN_ARTIFACT_STORAGE_WORKERD_TRANSFER_TOKEN` to the respective fleets' transfer secrets.
3. Check Den startup logs for `mcp_app_storage_migration_unavailable`. Missing transfer credentials disable background migration on that replica. Enable the organization after the migration worker is configured. On first save, an unbound artifact created after the cutoff can be placed on workerd while the organization is enabled. Older artifacts claim the primary first. The migration loop picks up new celld rows on subsequent passes. Existing reads, exports, writes and deletes follow the saved binding. The runner and personal agent hosts have their own configuration.

## During a move

Den claims one artifact per organization, freezes writes on the source cell, copies it, and compares both hosts' manifests. The source still serves reads. A save arriving after the freeze returns a temporary read-only error and can be retried. A verified digest, cutover time, and workerd binding commit together. Den activates target writes, clears the old source data, and keeps a small marker there to reject late writes. An interrupted worker resumes the recorded phase after its lease expires.

If verification fails, Den keeps the celld binding, reopens source writes, discards this attempt's staging copy, and records the failure for retry. A database belonging to another operation is preserved. The uncompressed archive limit is 64 MiB per cell. Turning off the feature leaves workerd-bound artifacts on workerd. A move back after accepting workerd writes requires a separately fenced and verified reverse copy and binding change.

## Track progress

The registry on the Den primary records each artifact's host, migration state, attempts, last error category, verified digest, and cutover time. For one organization, bind its ID to this read-only query using the database's stored ID representation.

```sql
SELECT config_object_id, backend,
       CASE WHEN backend = 'workerd' AND migration_attempts = 0
            THEN 'created_on_workerd' ELSE migration_state END AS state,
       migration_attempts, migration_error, migration_digest, migrated_at
FROM mcp_app_storage
WHERE organization_id = ?
ORDER BY created_at, config_object_id;
```

Keep these records through flag retirement. Completing a migration or toggling the flag preserves the record. Normal organization erasure still applies. At retirement, reconcile the records and host bindings before deciding whether to archive migration metadata.

## Operate the hosted artifact fleet

The [Render Blueprint](../../../ee/apps/artifact-storage-cell/render-workerd.yaml) defines one private service with two instances in Virginia. Den uses the service's internal hostname on port 8080. Each instance advertises its own private IP on port 7000 and maintains its own temporary working directory. R2 stores the confirmed writes. Use the same cluster key on both instances.

1. In the protected artifact deployment environment (`celld-production`, restricted to `dev`), set `WORKERD_ARTIFACT_BUCKET` to the dedicated `s3://<bucket>/artifact-storage` and `WORKERD_R2_ENDPOINT` to the R2 S3 endpoint. Set the environment secrets `WORKERD_R2_ACCESS_KEY_ID`, `WORKERD_R2_SECRET_ACCESS_KEY`, `WORKERD_ARTIFACT_STORAGE_TOKEN` and `WORKERD_ARTIFACT_TRANSFER_TOKEN`. The bucket key needs object read/write access to this bucket. The endpoint and bucket are shared between Render and the publisher.
2. Dispatch **Deploy artifact storage to workerd** on `dev` with `publish_only=true` for the initial catalog. The workflow uses a disposable prefix and random bearer to test a write across an empty-disk restart, then publishes the artifact bundle and reports its version and revision. Reserve `publish_only` for first provisioning.
3. Provision the Render service in Den's private network. Set `WORKERD_PRIVATE_NETWORK_HOST` to the hostname from the Den API's Render Internal address, without a port. Supply bucket credentials and a shared `WORKERD_CLUSTER_KEY` of at least 32 bytes. The storage and transfer bearers are already in the published bundle. Set `WORKERD_ARTIFACT_RENDER_SERVICE_ID` in the deployment environment. Dispatch the workflow with its default inputs and confirm the deploy goes live. Enable automatic publication by setting the repository Actions variable `WORKERD_ARTIFACT_DEPLOY_ENABLED=true`.
4. Check peer `/ready` and app `/health` on both instances. From the private network, run the fixture's `celld-smoke.mjs write` against the service with the storage bearer, roll the service, then run `celld-smoke.mjs read`. It verifies the rows and removes the fixture. Confirm at least two distinct fresh, non-draining leases with `cell-host nodes --bucket "$CELL_HOST_BUCKET" --json` before enabling an organization.
5. Use the per-organization procedure above to move existing bindings and validate new saves. Before retiring artifact celld, reconcile all organizations and remaining celld bindings, confirm no pending moves or deletes, verify backup restoration and account for older artifacts that can still claim the primary on first save. Den currently requires the celld primary in production. Make primary placement and migration-loop retirement an explicit subsequent change before removing that fleet. The headless runner has its own celld fleet.
