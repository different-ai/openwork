# Portable Workbot workspaces

The `portableWorkbotWorkspaces` flag defaults to off on Cloud and self-hosted. Owner: reachjalil. Enable it along with `workbotDifferently` on an installation pinned to a supported Differently build. Existing sandbox-only conversations keep their current computer.

## Contract status

| Source revision | Observed public behavior |
| --- | --- |
| OpenWork `6433a80edfebd43c592dde2face8b9df6ede5828` | Headless computers are recovered by a conversation-derived provider lookup key. The runner constructs a single provider instance. Conversation Files have their own store, with import and export manifests in the guest. |
| Differently `v0.1.0-rc.1` (`ee8cdffa6c3ba1d4394f7e095f3996f6c577d2e7`) | Sandbox creation, lifecycle, and snapshots. |
| Differently remote `pre-release` and local committed HEAD at `cb9ef0081ede58610d250626ff7afbec0d1764e0` | OpenAPI and the TypeScript SDK expose sandbox placement preview and gateway port operations. They have no workspace operations. |
| Differently workspace candidate `017216b413c3c84dba4699a6db3cf4eb3c6c32ad` | The committed server and SDK expose seed publication, workspace creation, checkpoint and restore operations. Attach, move and recover require a destination pool, and workspace creation does not accept an idempotency key. |

The standard **Open computer** request should send the selected template, the immutable seed reference for a new workspace or the existing workspace ID, and the required capabilities. For a visible Workbot desktop these include `exec`, `files`, and `ports.expose`. Add portable recovery when required by the pilot and leave memory-preserving sleep as a preference. A destination override belongs in operator diagnostics. On the currently documented sandbox create path, the adapter sends capabilities and leaves admission to Differently. Template inventory is useful during onboarding. It cannot decide whether a particular launch will be admitted.

The OpenWork adapter is implemented against Differently `pre-release` at `1d0d2f373ebed23811501ed5f74f38bef04742cd`. It uses a stable workspace with a published seed or explicit first-time empty initialization. Workspace open selects placement and reports reuse, resume, restart or restore. OpenWork persists the operation and displays whether apps survived or need reopening. On an older endpoint the sandbox flow remains available. The runner requires an exact configured build pin because the public version response does not advertise a portable workspace feature bit.

Standalone project storage exposes allocations, verified file versions, signed uploads/downloads, usage, retention, and copies without starting compute. It could back a future no-computer OpenWork file path with project-scoped storage permissions and a version-to-Files mapping. The Workbot pilot keeps conversation Files in OpenWork's existing storage.

## Files and recovery

- Put seed and project files under a dedicated project directory within `/workspace`. Checkpoint that directory as a tree that preserves edits and deletions. Keep its seed version in the server-side workspace binding. Require an explicit action to apply a later version.
- Reconstruct `/workspace/files` from authorized conversation attachments through the existing Files import flow. Initialize its copied-file tracking on the destination.
- Keep saved outputs in the existing conversation Files store. Keep `/workspace/out` outside the movable project tree and flush pending outputs through the existing export flow before checkpointing. Surface files that fail to save and give the user a way to keep them in the project tree before retrying. Verify saved outputs by file ID and digest after restore.
- Initialize `/workspace/.jobs` afresh. Its running markers, command receipts, and copied/exported manifests are local to the source guest. Filesystem backup in the existing desktop rebuild path has a different purpose and must keep its current behavior.
- Persist the connection, workspace, active sandbox and pending move in the conversation's server-side binding. Reserve the move before submitting it to Differently. Prevent new source work while the move is pending. Keep the source binding until destination restore is confirmed, then publish the new sandbox and link together. A failure keeps the source or the last committed checkpoint available for recovery.
- Apply rollout and compatibility checks to new moves. A disabled flag still permits reopening, reconciling in-flight moves, and cleanup. Keep the existing computer flow on older endpoints.

## Workbot file access while the computer is stopped

Use a conversation's Differently storage allocation as the durable project file tree. Workbot should list and read the last verified version with the project-scoped storage API. Show its save time because the guest can have newer, uncheckpointed edits. Scope this to the project directory and keep conversation attachments and saved outputs in OpenWork's existing Files store.

Differently `pre-release` at `d96dac1dee76ee1bbdc24df0f49de34d3a49ed33` supports versioned reads and writes without compute for standalone allocations. The public write route refuses an allocation assigned to a workspace writer, even while that sandbox is stopped. Detaching storage requires the sandbox to have ended and marks that workspace storage-detached. The current OpenWork pilot creates a workspace without a storage allocation.

The shared editing path needs a Differently operation that lets Workbot commit against an expected saved version while no guest can write, with an explicit conflict if the version changed. The next workspace open must apply that committed version before guest writes resume, including when the runtime can resume the original sandbox from memory. Preserve the previous version for recovery. OpenWork should address the allocation through its server-side conversation binding and use project-scoped permissions for reads and edits.

Acceptance: create and checkpoint a file in the VM, stop it, then list, read and edit the file from Workbot while the sandbox stays stopped and no replacement starts. Open the computer and compare the file digest against the offline edit. Verify a concurrent checkpoint or stale edit returns a conflict, that unrelated VM files stay out of the shared view, and that conversation Files downloads still work.

## Cloud and self-hosted pilot setup

Cloud operators can enable `portableWorkbotWorkspaces` for the selected test organization under **Admin → Organizations → Features**. A self-hosted pilot operator can set Helm `config.features.portableWorkbotWorkspaces` to true on the pilot installation. Configure one Differently project with Azure and GCP pools, an approved Workbot template, an immutable seed version, and a project-scoped key stored server-side. Verify both pools support the workspace operations before allowing a move.

## Presenter runbook

1. Choose **Open computer** in one Workbot conversation. Confirm Azure placement in details and verify the immutable seed before the first turn. Record the seed version, conversation ID, workspace ID and sandbox ID. Edit a seeded file and save a separate output to conversation Files. Record both SHA-256 digests.
2. Let the computer sleep. Choose **Open computer** again. Compare the user-facing outcome with Differently's response, check the sandbox ID, verify whether the apps stayed open, and open the browser link.
3. Use diagnostic placement controls to require recovery onto GCP. Choose **Open computer** and verify the checkpoint time, the message about reopening apps, a fresh sandbox ID, browser access, and the saved file and draft digests. Download the same saved output from conversation Files.
4. Edit the draft and capture its new SHA-256. Change eligible placement back to Azure and choose **Open computer**. Verify that hash, actual placement, browser access and recovery message. Check that the conversation and workspace IDs remain stable and only the current sandbox can write.
5. Interrupt recovery and restart the runner. Retry an ambiguous request with the same operation identity. Verify that no second writable computer appears. Disable the flag and verify that new operations are blocked while an open computer and an in-flight operation remain manageable.
6. Record OpenWork and Differently revisions, placement and recovery outcomes, IDs, hashes, Files results and cleanup. Remove pilot computers and workspace artifacts according to the configured retention policy.

Differently's `TestWorkspaceWithS3` passed at `017216b413c3c84dba4699a6db3cf4eb3c6c32ad` with local SeaweedFS 4.56 and fixture pools named Azure and GCP. It exercised seeding, a round trip with edits and deletion, same-key replay, failed-restore recovery, checkpoint recovery and staging cleanup. The same test failed upload verification against the Moto emulator. The successful provider test used local fixture pools. OpenWork adapter tests cover the pinned open and metadata contract. Placement on real Azure and GCP remains pending.

At Differently `1d0d2f373ebed23811501ed5f74f38bef04742cd`, the server's workspace S3 suite passed on local SeaweedFS. The standalone storage and workspace-allocation acceptance tests passed at the same revision. The managed Azure Blob and GCS tests require deployment credentials and were skipped locally. These provider checks complement the OpenWork adapter tests; the end-to-end Workbot journey remains pending on approved infrastructure.
