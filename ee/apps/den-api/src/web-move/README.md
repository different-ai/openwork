# Move one active Web member

Use the deployed Den API job image. The CLI accepts one reviewed member at a time. Choose a current Web membership with recent computer activity and check the existing feature override. A recent worker update is a secondary filter and can also reflect maintenance. Never derive the rollout list from worker timestamps alone.

Use the lowercase SHA-256 hex digest of the UTF-8 string `organizationId:userId` with no trailing newline as the owner argument. Keep fingerprints and receipts in the private operator environment. A fingerprint identifies a scope. Service authentication, Web access and the existing admin permissions still apply.

## Before copying

Deploy the [history endpoint](../web-history/README.md) and roll the [chat fleet](../../../headless-runner/cloud-chats/fleet/README.md). Keep the pilot organization and set the protected `WORKERD_CHAT_MEMBER_HASHES` variable to comma-separated owner fingerprints for any additional participants. The worker and relay both check this list. Use an empty list to return to pilot only. Updating the list does not grant Web access.

From the repository root in the job image, inspect the selected source.

```sh
node ee/apps/den-api/dist/web-move/cli.js inspect --owner "$OWNER"
```

Each run requires a single stopped computer, a current Web assignment, access and no active Cloud automation. It reserves the existing worker using its status and timestamp, starts that exact instance for maintenance and checks the attached storage. Starting an archive can return it to stopped state. No computer is created, replaced or deleted.

The source scan checks the primary and isolated engine databases and their WALs. It copies only those files into a private temporary directory and hashes the copies against the originals. The output contains counts and a digest of the normalized history. A missing database, incomplete migration, busy chat or inconsistent copy needs investigation.

When a computer has overlapping engine histories, the importer checks message coverage. If inspection reports divergent versions, compare them before retrying. Pass `--preserve-divergent` to inspect a copy that keeps each differing older conversation as a labeled alternative. Review the reported reconciliation and branch counts and use the same option for copy and verify. This option never overwrites an existing destination. Old interrupted replies retain their partial content. A recent or undated write still stops the job.

## Copy and switch

Use the digest from the inspected member. Without `--apply`, copy only inspects. Omit `--await-switch` for someone who already uses Cloud chats.

```sh
node ee/apps/den-api/dist/web-move/cli.js copy --owner "$OWNER" --expect "$DIGEST" --apply --await-switch
```

Copy saves and checks a second set of the source database files under `web-history-backups` on the existing mounted data volume. Keep that volume and the original computer. Workspace files stay on the computer and can be used when the member chooses it. The backup shares the volume's retention policy.

If an earlier attempt left an empty backup file, the job keeps the partial set and writes a complete set in its `retry` subdirectory. Use the verified set together, including the matching write-ahead logs. A mismatch during verification stops the transfer without overwriting existing files.

The job rechecks the source, transfers the sessions, verifies the destination independently and checks the source again. For a switch it also probes the member's session list. Only after receiving `verified_awaiting_member_switch` for the expected digest and counts, use the normal admin action to enable `cloudChats` for that one membership before the receipt deadline. The job checks the effective setting from the primary database and releases the reservation. A timed-out receipt is no longer valid. Check the member's effective flag, original instance and final job status before moving on.

A repeat run can reuse matching imports. To verify an unchanged snapshot separately, run the following command.

```sh
node ee/apps/den-api/dist/web-move/cli.js verify --owner "$OWNER" --expect "$DIGEST"
```

On failure keep the old route or restore the prior member override. Never overwrite a divergent destination or remove new chats created after a switch. Reinspect changed sources and review conflicts individually.
