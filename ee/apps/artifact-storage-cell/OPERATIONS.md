# Operate artifact storage on workerd

Den uses workerd for the first save of every hosted artifact, regardless of creation date. Reads, writes, exports and deletes follow its recorded host. The artifact storage product permission still controls access.

## Operate the hosted artifact fleet

The [Render Blueprint](./render-workerd.yaml) defines one private service with two instances in Virginia. Den uses the service's internal hostname on port 8080. Each instance advertises its own private IP on port 7000 and maintains its own temporary working directory. R2 stores the confirmed writes. Use the same cluster key on both instances.

1. In the protected artifact deployment environment (`celld-production`, restricted to `dev`), set `WORKERD_ARTIFACT_BUCKET` to a dedicated workerd prefix, such as `s3://<bucket>/workerd/artifact-storage`, separate from the old celld prefix and `WORKERD_R2_ENDPOINT` to the R2 S3 endpoint. Set the environment secrets `WORKERD_R2_ACCESS_KEY_ID`, `WORKERD_R2_SECRET_ACCESS_KEY`, `WORKERD_ARTIFACT_STORAGE_TOKEN` and `WORKERD_ARTIFACT_TRANSFER_TOKEN`. The bucket key needs object read/write access to this bucket. The endpoint and bucket are shared between Render and the publisher.
2. Dispatch **Deploy artifact storage to workerd** on `dev` with `publish_only=true` for the initial catalog. The workflow uses a disposable prefix and random bearer to test a write across an empty-disk restart, then publishes the artifact bundle and reports its version and revision. Reserve `publish_only` for first provisioning.
3. Provision the Render service in Den's private network. Set `WORKERD_PRIVATE_NETWORK_HOST` to the hostname from the Den API's Render Internal address, without a port. Supply bucket credentials and a shared `WORKERD_CLUSTER_KEY` of at least 32 bytes. The storage and transfer bearers are already in the published bundle. Set `WORKERD_ARTIFACT_RENDER_SERVICE_ID` in the deployment environment. Dispatch the workflow with its default inputs and confirm the deploy goes live. Enable automatic publication by setting the repository Actions variable `WORKERD_ARTIFACT_DEPLOY_ENABLED=true`.
4. Check peer `/ready` and app `/health` on both instances. From the private network, run the fixture's `celld-smoke.mjs write` against the service with the storage bearer, roll the service, then run `celld-smoke.mjs read`. It verifies the rows and removes the fixture. Confirm at least two distinct fresh, non-draining leases with `cell-host nodes --bucket "$CELL_HOST_BUCKET" --json`.

## Retire an existing celld artifact fleet

1. Before upgrading an existing installation, reconcile its source bucket with Den's artifact inventory, including older unbound artifacts, deleted artifacts and pending deletes. Resolve unexpected source data before turning on new placement. Preserve both prefixes and a recoverable backup.
2. Roll Den with its existing dual-host settings. A celld-only installation must provision workerd and configure its app URL and bearer before upgrading. Keep the source and target storage and transfer credentials through this deploy. New replicas place first saves on workerd. An older replica can still claim celld during the roll. Den drains celld bindings regardless of organization, verifies each copy, and resumes interrupted moves. Existing host assignments stay authoritative.
3. Once **every** Den writer is on this release, including background jobs, run this query on the primary. Repeat after drain and delete retries have run. Keep the source service available until the count is zero. A failed move stays on the source. Inspect its `migration_error` before retrying.

   ```sql
   SELECT COUNT(*) AS still_needs_source
   FROM mcp_app_storage
   WHERE backend = 'celld'
      OR migration_state IN ('copying', 'releasing', 'activating');
   ```

4. Set `DEN_ARTIFACT_STORAGE_BACKEND=workerd` with the workerd app URL and storage bearer, then redeploy every Den writer. This configuration runs without the legacy client or migration poller. Upgrade suspended replicas before returning them to service. Reopen a previously saved artifact, verify a new first save and test a restore into an isolated destination using the [backup procedure](./README.md#move-databases-back-up-and-restore).
5. Suspend the old **artifact** service after those checks. Keep the shared R2 bucket, storage credentials, backup job and headless runner. Retain host bindings and verified migration receipts, including digests and cutover times. After workerd accepts writes, moving back to celld requires a verified reverse copy with writes held. Restarting the old service alone cannot recover newer writes.

The removed rollout key is absent from the feature registry and admin controls. Keep historical feature changes and per-artifact migration receipts. After every older replica is retired, its stored rollout and organization overrides are inert.
