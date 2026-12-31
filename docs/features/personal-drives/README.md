# Personal drives

`personalDrives` is off by default on Cloud and self-hosted deployments. The feature owner is [reachjalil](https://github.com/reachjalil).

An organization connects one private S3-compatible location. Each member gets **My Drive** in Den. They can make folders, upload and download files, check storage, and allow or decline a chat request. The desktop and web sidebars link to the same Drive. Workbot and artifacts appear alongside ordinary files.

![My Drive showing a folder, an artifact, Workbot and a one-time chat request](my-drive.png)

## Try it with one organization

1. Apply Den migration `0267_personal_drives` and update Den, the web app, Workbot, the headless runner and the artifact storage cell. Use the same Den callback connection the runner uses for other authenticated callbacks. In the platform feature controls, enable `personalDrives` for the pilot organization only.
2. Create a private bucket or reserve a fresh prefix. Grant the storage principal `s3:GetObject`, `s3:PutObject` and `s3:DeleteObject` on objects below that prefix. Include permission to copy within the prefix for direct uploads. The adapter never needs to enumerate the bucket or change its ACL.
3. In **Organization settings → General → Personal drives**, select **Connect storage**. Enter the endpoint origin, region, bucket, optional path and both keys. For example, use `https://s3.us-east-1.amazonaws.com`, `us-east-1`, `team-storage` and `openwork`. Choose path-style addressing for a service that expects the bucket in the request path. Choose a per-member quota. The default is 10 GiB.
4. Keep **Direct uploads** off for private networks. Only Den needs to reach storage. Enabling it lets a browser send a signed PUT directly to storage. Allow PUT and the browser's content type in bucket CORS for the exact Den web origin. Cloud requires a public HTTPS origin. Self-hosted deployments can use private endpoints.
5. Choose **Test and save**. Den writes a random object, reads it back, verifies its bytes, checks a conditional copy when direct uploads are enabled, and deletes the probe. Saved keys are encrypted. Leave both fields empty to keep them, or supply both to rotate. Once the location has entries, changes to its address require a separate migration.

![Personal drives settings with saved keys and direct uploads off](settings.png)

## What members can see

An active membership determines the root on every request. There is no member selector. Organization administrators can manage the connection but have no special file access through OpenWork. The operator of the underlying bucket can read stored objects. Use a trusted bucket, restrict its IAM policy, and apply its retention and encryption settings accordingly.

The design borrows the small grants in [Google Drive's file scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) and the separation of [application data](https://developers.google.com/workspace/drive/api/guides/appdata). A chat using MCP calls `usePersonalDrive` to request one operation. It receives a link for the member to review in My Drive. The link opens the organization where the chat started, even after sign-in. Den verifies membership before showing the request. The person can decline or allow that exact request once within ten minutes. The chat retries with the same arguments and the returned request ID. Listing a folder grants no download rights. A changed file version or changed upload bytes require new consent. Workbot and personal agent approvals follow the verified conversation across turns. Other MCP clients must present the original credential identity. An agent's usual OpenWork connector and tool permissions still apply.

Cloud Chat asks directly in Build mode, including when automatic actions are enabled. Each prompt names the operation and path and distinguishes saving a new file from replacing a saved version. Listing a folder and reading a file require separate decisions. The runner must support these prompts. Plan mode and background tools cannot use the grant.

For example, ask an MCP chat to save a note as `Planning/brief.txt`. The first call returns a request ID and a review link. My Drive shows the requested path, size, expiration and short request number. After **Allow once**, the same conversation can retry that exact upload once. The tool has no operation for deleting files, changing storage settings, approving a request or viewing managed folders.

* Members can search, upload multiple files, download, replace and delete. A batch skips conflicting names and reports partial results. Replacing one file requires confirmation and its current ID. Folder deletion requires an empty folder.
* New artifacts bind to the creator's `.artifacts/<app>` folder. Drive holds the editable source and compiled app in `app.json`. Artifacts that save records also have a portable `database.sqlite` file, even before anyone adds a row. These files are the source of truth for the current revision. Select an artifact to see its text preview, collection names and storage use. **Open artifact** loads it through the usual authenticated app server. Existing apps keep their prior storage. The deployment's normal artifact storage availability still applies.
* Workbot and personal agents keep new saved files, previews and computer outputs under `.workbot` and `.agents/<agent>`. Prior files keep their original storage reference. Chat history, credentials and computer disks remain with their runtime.
* OpenWork Web connects the member's workspace under `.workspaces/<worker>`. **Add from workspace** saves a copy from the active project. When a standalone chat is active, the picker uses the same workspace as background tasks. Switching projects before saving requires a refresh. Saving another copy checks the source modification time, length, workspace and previous saved version. Removing the copy leaves the original intact. The picker omits hidden paths and heavy directories and searches up to 10,000 catalog entries.
* Files sent with Cloud chats are copied to `.workspaces/cloud-chats` after the chat service accepts them. The copy runs in the background. Workspaces and chat transcripts stay with their respective runtimes.
* A member cannot create or enumerate dot paths. Managed items use their own icon and preview. The application that owns the item controls its lifecycle.

![An artifact preview separates the app size from database storage](artifact-preview.png)

![Workbot saved files with links to Workbot and My Computers](workbot-assets.png)

## Consistency and operations

[S3 object keys](https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-keys.html) form a flat namespace. Den indexes folders, ownership, sizes and versions in MySQL. Keys start with the configured prefix, organization ID and membership ID. Each write has a fresh version ID. Den reserves capacity under a short member lock, transfers bytes outside the transaction, then checks ownership and the previous version again before publication. An outdated write returns a conflict. Downloads use the member's current index entry.

### Saving and restoring an artifact

Update the artifact storage cell before enabling the pilot. Den checks app permissions, membership and the Drive connection. It verifies the source and compiled HTML against the current package. The browser renders the app as usual. The worker caches the exact app by digest and serves reads from a matching SQLite generation. Bucket credentials stay in Den.

On a cold start Den restores missing app content and the storage index from Drive. If the worker database is missing or behind, Den verifies the SQLite file's size, digest, integrity and row count. It sends the rows in bounded pages. The worker stages them and makes the complete generation visible in one transaction. A missing or damaged file stops recovery. It never initializes blank replacement data for an existing package.

For a write, Den applies the validated change to a private copy of the current SQLite file. It uploads the new file and app manifest, then commits both versions and usage together before reporting success. A concurrent edit or failed upload leaves the previous pair in place. Reopen to retry a conflict. The worker can replay a committed change or recover from the full file on its next read. Larger databases take longer to save because each change writes a complete file.

Den still owns grants, deletion records, revision history and the Drive index. Back them up with the bucket. Recovery requires a live artifact and its ownership records. It does not recreate deleted artifacts or scan a bucket for apps. Removing a storage declaration preserves its private database for later reuse.

### Uploads and limits

[Signed URLs can be reused until expiry](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html). A ten-minute upload URL signs a fixed length and a random staging key. Publication checks the length, copies with the source ETag as a precondition and verifies the new object. Replaying the URL cannot change a published file. Set one lifecycle rule to expire objects under `<prefix>/<organization>/.staging/` after a day. Staging keys include the membership ID. Canceling a transfer releases the reservation immediately. Failed browsers that cannot reach Den fall back to expiration. Keep live objects outside lifecycle expiry. Back up Den's metadata and encryption keys along with the bucket.

The limits are 32 MiB through Den or from a workspace, 512 MiB by direct upload and 8 MiB through MCP. Cloud Chat supports text and binary files up to 32 KiB per call so a complete file fits in one tool response. App-managed objects have a 100 MiB ceiling and the originating service may impose a smaller limit. A member can have up to 10,000 Drive entries, including managed files. Pending uploads expire after 15 minutes. Look for requests returning 409 for stale versions or quota, 503 for storage failures and `drive_maintenance_failed` in Den. The usage meter counts logical files and reservations. Temporary objects and bucket version history can add provider charges.

Turn off **Enable personal drives** to stop access while keeping stored files. Turning off the platform flag also hides the controls. Re-enable the same location to resume access. Drive-backed artifacts need their original connection. Changing buckets requires a separate migration.

## Pilot checks

1. Verify **My Drive** is hidden with the flag off and before connecting storage.
2. Connect storage. With two members, create the same filename and confirm that each sees only their copy and their own storage total.
3. In two tabs, select different replacements for the same file before confirming either. Confirm both together. Immediately download in the winning tab and check the bytes. The other tab should show a conflict. Refresh and check there is one saved version and no outstanding reservation.
4. Approve one chat upload. Decline a second request. Confirm neither request can be used again.
5. Create a storage-backed artifact, write a record, then open the artifact from its preview. Check the database size and reopen the app on a fresh test worker. The existing record should appear without an import step.
6. Send a file to Workbot or an agent. Check the named file appears in the correct folder. Confirm old files are still readable.
7. If direct uploads are allowed, enable them and repeat an upload from the actual browser network. Turn them off and verify uploads through Den still work.
