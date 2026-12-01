# Portable Workbot workspaces

The `portableWorkbotWorkspaces` flag defaults to off on Cloud and self-hosted. Owner: reachjalil. The registry entry alone has no effect on Workbot and is not sufficient to start a pilot.

## Contract status

| Source revision | Observed public behavior |
| --- | --- |
| OpenWork `6433a80edfebd43c592dde2face8b9df6ede5828` | Headless computers are recovered by a conversation-derived provider lookup key. The runner constructs a single provider instance. Conversation Files have their own store, with import and export manifests in the guest. |
| Differently `v0.1.0-rc.1` (`ee8cdffa6c3ba1d4394f7e095f3996f6c577d2e7`) | Sandbox creation, lifecycle, and snapshots. |
| Differently remote `pre-release` at `485344c93a68ae509a5b51fa5854c10af3a82a55` | OpenAPI has no workspace seed, checkpoint, restore or move-operation route. |
| Differently checkout `7cd70bab7afcbb72ef561219d0abb3eaaccd1fed` | Sandbox and gateway port operations. The OpenAPI schema and TypeScript SDK lack workspace seed, checkpoint, restore and move-operation resources. |

Before implementing the provider calls, verify that the published API can create or open a workspace with an immutable seed reference, checkpoint its files under a stable workspace ID, restore that checkpoint to an eligible destination, and return an operation that can be discovered after an ambiguous response. Identify the pool capabilities and the ready or failed response fields from that revision. Pool-local snapshots and resume stay on the existing computer path.

## Files and recovery

- Put seed and project files under a dedicated project directory within `/workspace`. Checkpoint that directory as a tree that preserves edits and deletions. Keep its seed version in the server-side workspace binding. Require an explicit action to apply a later version.
- Reconstruct `/workspace/files` from authorized conversation attachments through the existing Files import flow. Initialize its copied-file tracking on the destination.
- Keep saved outputs in the existing conversation Files store. Keep `/workspace/out` outside the movable project tree and flush pending outputs through the existing export flow before checkpointing. Surface files that fail to save and give the user a way to keep them in the project tree before retrying. Verify saved outputs by file ID and digest after restore.
- Initialize `/workspace/.jobs` afresh. Its running markers, command receipts, and copied/exported manifests are local to the source guest. Filesystem backup in the existing desktop rebuild path has a different purpose and must keep its current behavior.
- Persist the connection, workspace, active sandbox and pending move in the conversation's server-side binding. Reserve the move before submitting it to Differently. Prevent new source work while the move is pending. Keep the source binding until destination restore is confirmed, then publish the new sandbox and link together. A failure keeps the source or the last committed checkpoint available for recovery.
- Apply rollout and compatibility checks to new moves. A disabled flag still permits reopening, reconciling in-flight moves, and cleanup. Keep the existing computer flow on older endpoints.

## Cloud and self-hosted pilot setup

After the Workbot routes, runner and UI are integrated, Cloud operators can enable `portableWorkbotWorkspaces` for the selected test organization under **Admin → Organizations → Features**. A self-hosted pilot operator can set Helm `config.features.portableWorkbotWorkspaces` to true on the pilot installation. Configure one Differently project with Azure and GCP pools, an approved Workbot template, an immutable seed version, and a project-scoped key stored server-side. Verify both pools support the workspace operations before allowing a move.

## Presenter runbook

1. Start one Workbot computer on Azure. Before the first turn, verify the onboarding README and scaffold. Capture the seed version, conversation ID, workspace ID, sandbox ID and actual placement.
2. Edit one seeded file, delete another, and save a draft under the project directory. Save a separate output to Files and record its ID and SHA-256. Confirm that **Move computer** explains that workspace files carry over and apps and running tasks end.
3. Move to GCP, open the destination link, and verify the edits, deletion, and draft. Download the saved output under the pilot egress policy and compare its SHA-256. Check that Files still lists the original file once.
4. Change the draft on GCP and record its SHA-256. Move back to Azure, reopen, and verify that SHA-256. The conversation and workspace IDs should stay stable and each destination should have a fresh sandbox ID.
5. Repeat with an interrupted move and runner restart. Observe the same operation ID, exercise an ambiguous retry and failed restore, and verify recovery. Disable the flag and check that existing computers and in-flight work remain manageable.
6. Record OpenWork and Differently revisions, placements, hashes, Files results and cleanup. Remove pilot computers and workspace artifacts according to the configured retention policy.

Live acceptance and provider contract tests for workspace operations are pending.
