# Personal drives

`personalDrives` is off by default on Cloud and self-hosted deployments. The feature owner is [reachjalil](https://github.com/reachjalil).

An organization connects one private S3-compatible location. Each member gets **My Drive** in Den. They can make folders, upload and download files, check storage, and allow or decline a chat request. Workbot and artifacts appear alongside ordinary files.

![My Drive showing a folder, an artifact, Workbot and a one-time chat request](my-drive.png)

## Try it with one organization

1. Apply the Den database migration and update Den, the web app, Workbot and the headless runner together. In the platform feature controls, enable `personalDrives` for the pilot organization only.
2. Create a private bucket or reserve a fresh prefix. Grant the storage principal `s3:GetObject`, `s3:PutObject` and `s3:DeleteObject` on objects below that prefix. Include permission to copy within the prefix for direct uploads. The adapter never needs to enumerate the bucket or change its ACL.
3. In **Organization settings → General → Personal drives**, select **Connect storage**. Enter the endpoint origin, region, bucket, optional path and both keys. For example, use `https://s3.us-east-1.amazonaws.com`, `us-east-1`, `team-storage` and `openwork`. Choose path-style addressing for a service that expects the bucket in the request path. Choose a per-member quota. The default is 10 GiB.
4. Keep **Direct uploads** off for private networks. Only Den needs to reach storage. Enabling it lets a browser send a signed PUT directly to storage. Allow PUT and the browser's content type in bucket CORS for the exact Den web origin. Cloud requires a public HTTPS origin. Self-hosted deployments can use private endpoints.
5. Choose **Test and save**. Den writes a random object, reads it back, verifies its bytes, checks a conditional copy when direct uploads are enabled, and deletes the probe. Saved keys are encrypted. Leave both fields empty to keep them, or supply both to rotate. Once the location has entries, changes to its address require a separate migration.

![Organization storage settings after connecting a local test bucket](settings.png)

## What members can see

An active membership determines the root on every request. There is no member selector. Organization administrators can manage the connection but have no special file access through OpenWork. The operator of the underlying bucket can read stored objects. Use a trusted bucket, restrict its IAM policy, and apply its retention and encryption settings accordingly.

The design borrows the small grants in [Google Drive's file scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) and the separation of [application data](https://developers.google.com/workspace/drive/api/guides/appdata). A chat calls `usePersonalDrive` to request one operation. It receives a link for the member to review in My Drive. The person can decline or allow that exact request once within ten minutes. The chat retries with the same arguments and the returned request ID. Listing a folder grants no download rights. A changed file version or changed upload bytes require new consent.

* Ordinary folders and files are member-managed. A new name must be free. Replacing a file requires its current ID. Folder deletion requires an empty folder.
* New artifacts bind to the creator's `.artifacts/<app>` folder. Den keeps the versioned source and compiled app in `app.json`. A storage-backed artifact also exports `database.sqlite` from its assigned storage host. Writes schedule a fresh export. The existing runtime owns live database transactions and permissions. Snapshots are asynchronous. Opening the artifact uses its normal runtime. Turning on Drive does not migrate existing apps.
* Workbot and personal agents keep new saved files, previews and computer outputs under `.workbot` and `.agents/<agent>`. Prior files keep their original storage reference. Chat history, credentials and computer disks remain with their runtime.
* A member cannot create or enumerate dot paths. Managed items use their own icon and preview. The application that owns the item controls its lifecycle.

## Consistency and operations

[S3 object keys](https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-keys.html) form a flat namespace. Den indexes folders, ownership, sizes and versions in MySQL. Keys start with the configured prefix, organization ID and membership ID. Each write has a fresh version ID. Den reserves capacity under a short member lock, transfers bytes outside the transaction, then checks ownership and the previous version again before publication. An outdated write returns a conflict. Downloads use the member's current index entry.

[Signed URLs can be reused until expiry](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html). A ten-minute upload URL signs a fixed length and a random staging key. Publication checks the length, copies with the source ETag as a precondition and verifies the new object. Replaying the URL cannot change a published file. Expire leftover objects under each member's `.staging/` prefix after a day. Keep live objects outside lifecycle expiry. Back up Den's metadata and encryption keys along with the bucket.

The transfer limits are 32 MiB through Den, 512 MiB by direct upload and 8 MiB for chat tool calls. Pending uploads expire after 15 minutes. Look for delayed saves in My Drive, requests returning 409 for stale versions or quota, 503 for storage failures and `drive_maintenance_failed` in Den. The usage meter counts logical files and reservations. Temporary objects and bucket version history can add provider charges.

Turn off **Enable personal drives** to stop access while keeping stored files. Turning off the platform flag also hides the controls. Re-enable the same location to resume access. There is no automatic restore or migration between buckets.
