# Managed deployments

A workspace owner installs OpenWork in their own cloud from hosted OpenWork,
approves it in the provider console or Cloud Shell, and then sees its status
checks and available updates in **Manage › Deployments**. AWS, Google Cloud and
the deployment agent tools share `managedDeployments` (cloud only, off by
default). GCP remains unverified until a real
published release and approved customer-project install pass. Design and contract:
`infra/managed-deployments/README.md`.

## What the customer needs

- An AWS account and someone who can create a CloudFormation stack with IAM
  resources in it. Choose the network when creating the deployment:
  - **New dedicated network** (default): the installer creates a VPC, one NAT
    gateway and an ECS cluster. Use an account that holds nothing else
    (an AWS Organizations member account is ideal).
  - **Existing VPC**: the installer uses your VPC, two or more private subnets
    (in different availability zones, with outbound internet through NAT or a
    transit gateway) for services and the database, two or more public subnets
    for its load balancer, and optionally your ECS cluster. The VPC needs DNS
    resolution and DNS hostnames. Services in a shared cluster are named
    `ow-<id>-den-api` and `ow-<id>-den-web`. The installer checks all of this
    before changing anything and explains what to fix.
- A **public Route 53 hosted zone in that account** containing the address,
  for example `openwork.example.com` in zone `example.com` (or a delegated
  `openwork.example.com` zone). The installer creates `openwork.example.com`,
  `api.openwork.example.com` and their certificates.
- One of the supported regions. Expect roughly $100–150 a month at the small
  size (two Fargate services, `db.t4g.micro` RDS MySQL, an Application Load
  Balancer, one NAT gateway, public IPv4 addresses). AWS bills the customer.
- If the domain (or a parent domain) has CAA records, they must allow
  `amazon.com`, or AWS cannot issue the HTTPS certificate. The installer
  reports this as a certificate failure; fix the record and retry, and the
  retry requests a new certificate.
- Brand-new AWS accounts sometimes start with a CodeBuild build quota of zero.
  If the stack fails with "CodeBuild is not yet available in this new AWS
  account", request the CodeBuild concurrent-build quota increase and retry.

## Customer flow

1. **Create deployment**: name, AWS account ID, region, address, hosted zone ID,
   first administrator email, cost confirmation.
2. **Prepare AWS approval** › **Review and approve in AWS**. The CloudFormation
   console opens prefilled. Review the installer permissions, acknowledge IAM,
   create the stack. Nothing is launched until this approval.
   If your organization signs in through an AWS access portal (IAM Identity
   Center), save it under **AWS sign-in** first (feature
   `managedDeploymentAwsSignIn`, see
   [`features/managed-deployment-aws-sign-in`](./features/managed-deployment-aws-sign-in/README.md)):
   the approval link then opens through the portal in the deployment's account.
3. OpenWork shows the installer's six steps as they happen (about 15–25
   minutes): installer connected, release verified, account and domain verified,
   infrastructure installed, services started, HTTPS and database verified.
4. **First sign-in**: open `https://<address>/setup` and enter the one-time code
   from the deployment's Secrets Manager secret (`ow-…-den-…`), field
   `DEN_INITIAL_ADMIN_BOOTSTRAP_CODE`. OpenWork never receives this code.
   Configure SSO after setup. Outbound email is off until it is set under
   **Edit configuration** (see Outbound email); until then invitations are
   saved and shared with **Copy invite link**.

## Gateway-backed AWS runtime

With `managedDeployments` and `managedDeploymentAssistants` enabled for the
organization (cloud only, off), new AWS installations include the complete
Gateway-backed runtime. Only computers are optional. Existing core/legacy
installations keep their topology until the owner selects the Gateway profile
and approves it in AWS: with an explicit newer Update, or, with
`managedDeploymentConfigUpdates` on, with a configuration change at the
installed version (see "Configuration changes" below). GCP keeps its existing
profile.

- **AI/model Gateway**: included at `https://models.<address>`. After first
  sign-in, configure upstream provider credentials, model grants and the default
  model inside the installed Den. Model traffic uses existing Gateway
  authorization; no shared upstream model key is injected into the runner.
- **Headless runner**: one private Fargate task with conversation history/files
  on encrypted EFS. Existing networks need exactly one private service subnet per
  availability zone for EFS mount targets. No external runner URL is offered.
- **Workbot**: included browser chat at `https://chat.<address>`. Gateway and
  Workbot add DNS records and expand the HTTPS certificate.
- **Slack and Automations**: execution is included on that runner. Slack still
  needs its real app, connection, OAuth and workspace policy configured inside
  the installed Den. Installed services alone do not complete that setup.
- **Computers (optional)**: **Off** by default. Daytona is preferred when a
  conversation needs a sandbox; Freestyle is also supported. Daytona requires a
  chosen snapshot. These are not required for chat, Slack replies or
  connector-based headless Automations. Freestyle also needs the prepared
  computer snapshot matching the pinned runner release in that provider account;
  the installer does not build it. Provider configuration does not grant members
  computer-use permission: enable it for intended members through the installed
  Den's normal operator controls, without overriding kill switches or locks.
  **Computers run in the selected provider's cloud, outside the customer's AWS account.**

Only an enabled computer provider needs its API-key secret in the target AWS
account/region's Secrets Manager. Supply the full ARN, never the value. ECS reads
it directly; hosted OpenWork, Terraform and the installer do not receive its
plaintext. The reference uses the AWS-managed Secrets Manager encryption key;
custom KMS grants need separate review. Keep it available through updates.
Model credentials belong in the installed Den's encrypted Gateway provider
workflow, never the hosted deployment form, Terraform inputs, approval command
or chat. Legacy direct-model inputs remain compatible for legacy installs but
are ignored by the Gateway profile. Generated application/runner secrets remain
in the customer's encrypted Terraform state.

The core-only cost estimate above excludes the extra Gateway, runner and Workbot
Fargate tasks, EFS, backups and computer/model-provider charges. Daily EFS recovery points
are kept for seven days. A recovery point is not an application-consistent SQLite
export or proof that a restore has succeeded. The health panel reports runner,
Workbot, EFS and completed-backup checks without reading conversation content.
A newly installed disk is not reported as backed up before a recovery point
exists.

**Updates need a maintenance window.** The single runner stops before its
replacement starts to prevent two tasks opening the same SQLite database.
Active turns and headless Automations can be interrupted; there is no automatic
turn drain. Stop new work and let known active runs finish before approval.
Inspect the actual outcome before retrying an interrupted action. Extra EFS and
Backup IAM grants require customer re-approval of the new CloudFormation template
**before** its Terraform payload runs. See the installer README for ordering,
certificate handover, secret preservation and retained-resource cleanup.

This optional profile is **unqualified until its real managed-install and
approved-Update proof is recorded**. Offline tests alone do not establish that
Workbot chat, Slack thread delivery, headless Automations or Freestyle commands
work on a live install. Do not enable production installer publication based on
an available form or a green plan.

The 17 November 2026 isolated qualification observed a real fresh managed install,
then an approved Update enabling the optional services on that same install. Its
certificate cutover, encrypted EFS/backup and secret-preservation checks passed.
**The application qualification failed:** Workbot Send returned HTTP 403
`gateway_not_configured`, and a real scheduled headless Automation failed
`provider_unavailable` at the current runtime's Gateway-only model-selection
policy. This was tested with fixed OpenWork `0.18.67` application digests and
isolated test-only installer versions, not production release coordinates.
Those failures are retained for the legacy/direct configuration. The selected
architecture now includes the native Gateway and keeps runtime authorization
unchanged. The direct-model runtime proposal was cancelled before any code or
images were created. A new approved Gateway-profile Update and complete model
checks remain required; infrastructure health is not a successful model turn.
The actual scheduled daily EFS backup has since completed encrypted with its
configured plan/role; restore remains untested. The installer README keeps each
`Passed`, `Failed` and `NotRun` result distinct.

## From an agent (MCP)

With `managedDeployments` on for the organization (cloud only, off by
default), agents connected to the OpenWork MCP gateway can drive the same flow
through `search_capabilities` / `execute_capability`:

1. Read readiness (`GET /v1/managed-deployments/configuration`).
2. Record the target (`POST /v1/managed-deployments`) after confirming the
   account or project, address and who is billed.
3. Prepare the launch (`POST /v1/managed-deployments/:id/launch`). The response's
   `handoff` is the one step the person takes in their own cloud: `open_link`
   (AWS install: approve the prefilled CloudFormation stack) or
   `run_in_cloud_shell` (GCP, and AWS retry/update: open the cloud shell link and
   run the verified command; on GCP the command starts a Cloud Build build and
   returns). OpenWork never runs it. Calling it again reopens the same pending
   run.
4. Follow progress (`GET /v1/managed-deployments`) and give the person `webUrl`
   once health reads operational.

Agents cannot remove deployment records or call the installer's enrollment,
milestone or health endpoints. The routes keep their permissions
(`deployments.view` / `deployments.manage`) and feature checks; turning
`managedDeployments` off hides the capabilities and blocks new launches without
affecting running installs or authenticated enrollment and health reports.

## Status checks

A read-only Lambda health agent in the customer's account reports every
5 minutes: API, database connection, web app, services running, load balancer
targets, database instance, database storage, backups, and the HTTPS
certificate. The deployment reads **Operational**, **Degraded** (warnings or a
non-critical failure), **Down** (API, web, database connection or services
failing) or **Not reporting** (no report for 16 minutes; the last known checks
stay visible). Reports are authenticated by the agent's AWS role identity and
bound to the exact report body; replays are rejected. The existing 30-per-hour
burst limit uses fixed windows so normal five-minute reports do not accumulate
into a later lockout. Existing counters expire normally; deployment does not
clear them or bypass throttling.

## Updates and recovery (approval required)

- **Update to X** appears when the published installer is newer than the
  running version. **Retry** appears after a failed or stalled run.
- Both produce an account-checked command for AWS CloudShell that updates the
  existing installer stack with the new release. The runner re-plans with the
  retained state, refuses to delete or replace the database, secrets or VPC,
  applies, and re-verifies health. Customers approve every change; there are no
  automatic updates.
- **Shared-module adoption requires a new IAM approval and a maintenance window.**
  Review the generated CloudFormation template with `CAPABILITY_NAMED_IAM`: the
  migration Lambda, its deployment-scoped role and logs are new grants. Existing
  template approval is not sufficient. The runner drains old migration-capable
  tasks before the single migration, keeps existing keys/state-backed secrets,
  and refuses data-bearing replacement. A failed adoption stays in maintenance;
  inspect the migration outcome before retrying. No legacy automatic rollback or
  wildcard task-definition deregistration permission is used. See
  `infra/managed-deployments/README.md` for exact ordering and provider-upgrade risk.
- Deleting the installer stack does **not** delete OpenWork, its database or the
  Terraform state. To remove a deployment, see
  [Tune, take over and remove](#tune-take-over-and-remove-aws).

## Configuration changes (approval required)

With `managedDeploymentConfigUpdates` on (cloud only, off by default), an owner
edits an installed AWS deployment without waiting for a newer installer:
**Edit configuration** changes the first administrator email, sets outbound
email, adds the gateway runtime, or changes its cloud computers. Renaming is
saved at once.

- The change re-runs the installer the deployment already has, with the new
  values, through the same account-checked AWS CloudShell command an Update
  uses. Nothing changes in AWS until the customer runs it, and the deployment
  keeps showing its installed configuration until that run has verified health.
- The address, AWS account, region, hosted zone and network are fixed at
  installation, and the gateway runtime cannot be turned off. Such a request is
  refused before anything is prepared.
- Adding the gateway runtime this way requires the deployment to run the
  currently published installer; otherwise Update adds it together with the
  newer installer.
- Editing is locked while an install, retry or update is unfinished. A prepared
  change that was not approved can be replaced or discarded; its command, if
  run afterwards, is refused when the installer enrolls and changes nothing in
  the deployment.
- A change to the first administrator email matters before first sign-in or
  when no active owner is left. It never removes or replaces an administrator
  who has signed in.

### Outbound email

A managed AWS deployment sends invitations and sign-in codes through the
customer's own SMTP relay, for example Amazon SES SMTP. It is off by default.

1. Run **Update** if the deployment is not on the currently published
   installer. Older installers do not know the mail settings, and the fields
   stay locked until then.
2. If the relay needs a sign-in, create one Secrets Manager secret in the
   deployment's AWS account and region whose value is JSON with `username` and
   `password` keys, encrypted with the default AWS-managed key. OpenWork is
   given only its ARN and never reads the value.
3. **Edit configuration → Outbound email**: sender address, SMTP host, port
   (587 with STARTTLS by default; tick TLS for port 465) and the secret's ARN.
   Review, then approve the command in AWS CloudShell.

The API and web app restart with the new settings. If the secret cannot be read
or lacks either key, the new tasks do not start and the run fails. Emptying every field turns outbound email off again. The sender must be an address the relay accepts (in SES, a verified identity, and
the account out of the SES sandbox to reach unverified recipients).

Agents cannot prepare configuration changes through MCP. Details, refusal codes
and the kill switch: `docs/features/managed-deployment-config-updates/README.md`.

## Tune, take over and remove (AWS)

After every successful apply the installer writes a folder named `applied/`
beside the Terraform state in the customer's bucket
(`s3://<state bucket>/deployments/<deployment id>/applied/`). Its `README.md`
has the exact commands for that deployment. It holds no secrets and no state.

- **Tune.** The customer writes `deployments/<deployment id>/overrides.json` in
  the same bucket. The next run they approve (update, retry or configuration
  change) applies it; there is no separate "apply tuning now" action yet. Allowed:
  API and web CPU, memory and task count; database tier, disk size and
  Multi-AZ; `OTEL_` environment variables; log retention. The installer checks
  the file before it changes anything. A setting that is not allowed fails the
  run with "Infrastructure installation failed", and the installer log in AWS
  CodeBuild names it. The database version, deletion protection, backups,
  secrets and the network cannot be tuned. AWS runs a fixed number of tasks, so
  `max_instances` must equal `min_instances`. Changing the database tier
  restarts the database.
- **Take over (eject).** The customer writes
  `deployments/<deployment id>/ejected.json`, downloads the bundle named in
  `applied/release.json`, copies in the recorded inputs and backend settings,
  and runs `terraform init` and `terraform plan` with their own AWS identity.
  The plan is expected to show no changes. While the marker exists the
  installer refuses every run and changes nothing; status checks continue.
  From then on the customer reviews every plan themselves: the installer's
  refusal to delete or replace the database, secrets, storage and network no
  longer applies. OpenWork still lists the deployment and offers updates; a run
  started for it fails with the reason in the installer log. Deleting the
  marker hands the deployment back.
- **Remove.** The customer takes the deployment over, turns off RDS deletion
  protection, runs `terraform destroy`, and then removes what
  `applied/unmanaged.json` lists: retained task definition revisions, the
  installer stack and its log groups, the final database snapshot, and last
  the state bucket.

None of this has run against a live account yet. Before release, an isolated
account must show an install and an update that write `applied/`, a takeover
plan with no changes, a tuned update, a refused file, a refused run after the
marker, and a complete removal. Details and the bucket layout:
`infra/managed-deployments/README.md`.

## Operator setup

1. Build an installer for an **already published** image version:
   `node infra/managed-deployments/tools/build-release.mjs aws <version> <dir>`
   (or run the **Managed Deployments** workflow with that version).
   A separately approved isolated test may use a newer installer version plus
   `--image-pins <approved-json-file>` for a registry-verified existing application
   pair. That is a real version-increasing Update, not Retry or a fictitious image
   tag. Never point production Den at those test-only artifacts.
2. Publish from a dedicated release account into a versioned, encrypted S3
   bucket whose `releases/*` objects and pinned versions are publicly readable
   (`s3:GetObject` and `s3:GetObjectVersion`, not public listing) and nothing else:
   `node infra/managed-deployments/tools/publish-release.mjs <dir> <bucket> <account-id> <region>`.
   It refuses the wrong account and overwrites, and prints URLs pinned to
   immutable object versions.
3. Set on hosted den-api: `DEN_MANAGED_DEPLOYMENT_AWS_VERSION`,
   `DEN_MANAGED_DEPLOYMENT_AWS_TEMPLATE_URL`, `DEN_MANAGED_DEPLOYMENT_AWS_BUNDLE_URL`,
   `DEN_MANAGED_DEPLOYMENT_AWS_BUNDLE_SHA256`. `DEN_API_PUBLIC_URL` must be the
   public HTTPS API origin (it receives enrollment, milestones and heartbeats).
4. Turn `managedDeployments` on for an internal organization in `/admin`, then
   roll out. Turning it off blocks new launches and hides the page; running
   installs keep reporting and nothing in customer accounts changes.

## Publication troubleshooting

The Deployments page is not proof of installer publication. A feature rollout
only allows the page/API; it does not produce or publish release artifacts.
The **Managed Deployments** workflow's pull-request runs verify code only.
A manual run builds artifacts for operator review; it deliberately does not
publish them or configure hosted Den.

The configuration API reports `not_configured`, `invalid_configuration`,
`feature_disabled`, or `not_supported`, with missing/invalid **field names**
under Technical details (never configuration values or credentials). The
operator must publish real reviewed artifacts and set all four provider fields
and a public `DEN_API_PUBLIC_URL` origin. GCP URLs must pin GCS object
generations. Local fixture URLs must never be used in a real environment.
`available` means syntactically configured and enabled, not a live cloud
installation; checksum verification and cloud identity checks happen at launch.

A cloud CLI login on the customer's Mac cannot fix server-side publication.
Do not hide the lock, invent a checksum or configure a mutable/latest artifact
to make the page look ready. Publication, hosted configuration, and rollout
changes require explicit operator approval.

## Stable-release currency

The **Managed Stable Installer** workflow prepares a candidate from GitHub's
latest public stable release after release/image-publisher completion, with a
six-hour reconciliation fallback. It does not select `dev`, alpha, draft or
prerelease images, and it does not upgrade customer installations. Candidate
preparation verifies the release tag's commit, exact Linux/amd64 image digests
and OCI source identity, then runs installer and container/bootstrap checks.
These checks are **not** a real-cloud fresh-install or approved-Update receipt.

After checks pass, the AWS job publishes the immutable installer objects to S3.
Publication does not change Den. To set the latest stable AWS installer as the
default, run **Managed Stable Installer** on `dev` with `provider=aws` and
`promote=true`, then approve the `managed-installer-production` deployment in
GitHub. Review the published version and the run's checks before approving.
That environment must require a reviewer and prevent self-review. A newer
stable release appearing before approval invalidates the pending promotion.

Before retiring a Den Admin pin, copy its exact effective release coordinates
into the matching `DEN_MANAGED_DEPLOYMENT_*_RELEASE` environment value. Verify
that Den advertises the same version after cutover; do not let an older
environment value silently become the default.

Before enabling promotion, deploy the atomic configuration reader below and
verify the configuration API from a controlled internal organization. A Render
`live` deploy proves deployment completion, not installer availability: after
promotion, verify that `GET /v1/managed-deployments/configuration` advertises the
reviewed version before handing out new approvals.

AWS promotion requires explicit operator configuration (never infer an account
or create public access as a workaround):

- `MANAGED_DEPLOYMENT_AWS_RELEASE_ROLE_ARN`: a narrowly scoped GitHub OIDC role
  in the release account, trusted only for the repository's
  `managed-installer-publish` environment, restricted to the default branch.
- `MANAGED_DEPLOYMENT_AWS_RELEASE_ACCOUNT_ID`,
  `MANAGED_DEPLOYMENT_AWS_RELEASE_BUCKET`, and
  `MANAGED_DEPLOYMENT_AWS_RELEASE_REGION`.
- Existing `RENDER_API_KEY` and `RENDER_DEN_CONTROL_PLANE_SERVICE_ID` secrets.
- Publisher permissions include `s3:ListBucketVersions`, bucket/versioning reads
  and conditional object creation, plus public verification of immutable bytes.
  They do not require bucket-policy changes or object deletion.

GCP remains candidate-only in this workflow. Do not silently enable an
unconfigured provider or substitute GKE/Helm testing for managed Cloud Run
qualification. Existing explicit GCP publication steps below still apply.

### Atomic configuration and safe recovery

Promotion writes **one** non-secret coordinate record on hosted Den:
`DEN_MANAGED_DEPLOYMENT_AWS_RELEASE` (the configuration reader also supports
`DEN_MANAGED_DEPLOYMENT_GCP_RELEASE`). Its value is a JSON object with exactly:

```json
{
  "version": "0.18.65",
  "templateUrl": "https://release-bucket.s3.us-east-1.amazonaws.com/releases/aws/0.18.65/cloudformation.json?versionId=immutable-template-version",
  "bundleUrl": "https://release-bucket.s3.us-east-1.amazonaws.com/releases/aws/0.18.65/bundle.tar.gz?versionId=immutable-bundle-version",
  "bundleSha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}
```

This is a schema example, **not published artifacts**. Use only the publisher's
verified coordinates and hash. AWS uses regional S3 object-version URLs; GCP
uses exact GCS generation URLs. The control-plane origin still comes only from
`DEN_API_PUBLIC_URL`; the coordinate record cannot override it.

When the record is absent, the four legacy provider fields remain supported.
When present but invalid, Den fails closed: it never silently revives an older
legacy pin. Production promotion changes only this selected record and requests
one Den deploy; it never bulk-rewrites unrelated environment values. Workflow
writers share the `den-api-env` concurrency lock and re-read the selected key
before writing. Render has no server-side compare-and-swap: dashboard/external
API writers must respect that operational lock too.

An old/out-of-order candidate cannot downgrade the advertised release. The
same version with different bytes or coordinates is refused. Re-running a
partial publication reuses only identical, publicly verified immutable object
versions; conflicting bytes fail before uploads. If an installer fix changes
an already-published version, publish a new reviewed version rather than
replace its objects. Deterministic archives require Python 3 alongside the
registry tooling.

On ambiguous publication/configuration/deploy failure, inspect the actual
objects, selected record and deploy receipt before retrying. No automatic
rollback or uncertain mutation replay is performed. Leave pending GitHub
promotion requests unapproved to keep the current default; the existing
`managedDeployments` kill switch blocks launches while authenticated enrollment and health reporting
continue. An operator may deliberately restore a prior coordinate record after
review, but that affects new approvals only—it never rolls back a customer's
database. Pending approval runs retain their frozen coordinates.

Automatic **preparation** does not yet mean zero-touch production promotion.
After merging, configure credentials and complete real-cloud qualification
before claiming that the live managed installer follows the latest release.

## Google Cloud (GCP)

The installation runs in the customer's project as a **Cloud Build build under
the deployment's runner service account**, as AWS runs in CodeBuild. A person
approves it in Cloud Shell; that terminal only bootstraps and starts the build.
It no longer asks for a Google application-default sign-in, nothing
impersonates a service account, and the terminal can close. Enrolment renews
the run's three-hour lifetime for every run kind, so a slow approval does not
shorten the installation. **This runner, tuning and take-over are not yet proven
on a live project**: `infra/managed-deployments/gcp/README.md` lists the exact
checks required before a release that contains them is published.

The managed installer uses the shared Cloud Run module with explicit legacy
naming and state-backed secrets. Existing and fresh managed installs stay on
**MySQL 8.0**; the direct module default remains 8.4. No major database upgrade or
secret rotation is part of adoption. The October 21 isolated Den Update passed
on head `26fdbbf2bf`, including the Google provider 6→8 transition and data,
secret and sign-in preservation for its frozen image set. This historical run
used a dev-built legacy baseline, not a published stable installer. It does not
qualify newer application images.

**Updates require customer re-approval and a maintenance window.** Bootstrap adds
one deployment-specific custom role containing only `monitoring.timeSeries.list`
(the approving administrator needs custom-role creation permission). The runner
clears traffic tags, disables and observes the drain of only the two owned
services, runs one native migration, prepares API-only revisions while disabled,
then verifies actual latest-ready traffic before separately restoring autoscaling.
This causes a short outage on every update while services are scaled to zero,
including during migration. Previously old code kept serving during migration.
Fence/readiness CLI calls and drain-token minting each have a 30-second timeout.
Missing/stale drain evidence, a command timeout or failed/unknown migration
blocks progress without automatically resuming services or replaying the command.
Inspect partial outcomes before retrying. A pre-resume failure retains maintenance,
but a later health failure can happen after traffic resumes. Revision tags are
removed and must be recreated on the new revisions if needed.
The managed-deployments owners must still accept this behavior before merge or
publication. Before publishing newer application images, qualify that exact
image set with a live upgrade. Use a genuinely newer isolated test installer for
Den Update; same-version protection stays unchanged.

Use a dedicated billing-enabled project, a supported region, and an already
public authoritative Cloud DNS zone for the chosen address. The region list is
`gcpRegionSchema` in `packages/managed-deployments/src/schema.ts`. It includes
`asia-east2` (Hong Kong) on the strength of Google's public region lists; no
live install has run there yet. Cloud SQL backups keep Google's default
location, the nearest multi-region, in every region except `asia-east2`, where
they are stored in the region because no backup multi-region contains Hong
Kong. Residency there is still incomplete: secrets replicate globally and the
load balancer is global. The form requires
both project ID and number, zone name, domain, first administrator email, and
cost/permission consent. IAM permissions are project-wide in this initial
profile; do not use a shared production project. See
`infra/managed-deployments/gcp/README.md` for permissions, policy limits and
the backup-location limits.

1. Build a local reviewed installer for an exact published image version:
   `node infra/managed-deployments/tools/build-release.mjs gcp <version> <dir>`.
   Docker registry inspection resolves and verifies unique Linux/amd64 manifest
   digests at operator build time. The checksummed bundle records fixed image
   repositories and digests; customer runs reject missing pins and never pull
   source version tags. The builder needs registry access, not a Docker daemon.
2. After explicit publication approval, publish into an existing dedicated,
   versioned, publicly readable release bucket:
   `node infra/managed-deployments/tools/publish-gcp-release.mjs <dir> <bucket> <release-project-id> <release-project-number>`.
   It checks project/bucket identity, refuses object overwrites, pins generations,
   and verifies unauthenticated downloads and hashes before printing configuration.
   It does not create a bucket or change IAM/public-access policy. This initial
   publisher requires an unconditional `allUsers` → `roles/storage.objectViewer`
   bucket policy; conditional policies and per-object ACLs fail closed. Failed
   multi-object publication can leave partial uploaded objects, but prints no
   ready configuration and never deletes or changes cloud resources.
3. Set `DEN_MANAGED_DEPLOYMENT_GCP_VERSION`,
   `DEN_MANAGED_DEPLOYMENT_GCP_TEMPLATE_URL` (the pinned tutorial),
   `DEN_MANAGED_DEPLOYMENT_GCP_BUNDLE_URL`, and
   `DEN_MANAGED_DEPLOYMENT_GCP_BUNDLE_SHA256` on hosted Den. The control plane
   must have a publicly reachable HTTPS origin.
4. Only after live rollout gates pass, opt an internal organization into both
   features through `/admin`. Turning GCP off blocks create/launch but keeps
   existing records and authenticated reports; it never removes cloud resources.
5. Create a deployment and prepare approval. Review the generated command,
   open Google Cloud Shell, and run it there. The command verifies the pinned
   bundle before extraction/execution. The installer checks project number and
   DNS and asks for the exact project ID as approval. With the approving
   person's own credentials it enables APIs, creates the deployment's
   identities and state bucket, and lets that person start builds as the runner
   account. It then submits one build, prints its log link and exits. It never
   asks for service-account keys or application-default credentials. The
   approving person also needs permission to create Cloud Build builds.
6. The build verifies the pinned bundle again, enrols with OpenWork using an
   identity token the runner account mints for itself, mirrors the pinned
   images and runs Terraform as the runner with customer-owned, private,
   versioned GCS state. Cloud SQL backups/deletion protection and plan checks
   protect data-bearing resources. Updates/retries require another explicit
   approved command; there is no automatic update. A deployment bootstrapped
   from Cloud Shell keeps its bucket, state and runner account and moves to
   builds on its next run.
7. Open `https://<address>/setup` and retrieve
   `DEN_INITIAL_ADMIN_BOOTSTRAP_CODE` from the deployment's Secret Manager
   secret. OpenWork never receives it. The build log (Cloud Logging, in the
   customer's project) and Cloud Run logs contain installer/service
   diagnostics; the read-only health job posts allowlisted checks every five
   minutes with a Google-signed, exact-body-bound ID token. Old reports remain
   visible when reporting stops; unknown checks are not shown as successful.

Expected costs include Cloud Run, Cloud SQL, global HTTPS load balancer,
Artifact Registry, DNS, Scheduler, Cloud Build minutes and storage; review
current Google pricing rather than reusing AWS estimates. No live project has
been installed by these local tests. Gateway/automations are disabled in the
initial GCP profile.

### Tune

A customer changes size without a new installer and without taking over: write
`overrides.json` in `deployments/<deployment id>/` in the state bucket, then
approve an Update or Retry. The keys and units are the ones AWS uses: `api` and
`web` (`cpu`, `memory`, `min_instances`, `max_instances`), `database` (`tier`,
`disk_size_gb`, `high_availability`) and `extra_environment` (`OTEL_` names that
carry no credential). On Cloud Run the maximum may exceed the minimum.
`log_retention_days` is refused on Google Cloud with a message: logs live in
the project's Cloud Logging buckets. Sizes cannot go below the `small` profile,
and anything else in the file, including the database version, deletion
protection and secrets, stops the run at "Google Cloud project and domain verified" with
`infrastructure_failed`, before anything changes. A plan that would shrink the
database disk is refused the same way. Tuning uses the update's maintenance
sequence, so plan the same short outage. Values, limits and an example:
`infra/managed-deployments/gcp/README.md#tune`.

### Take over (eject)

After every successful apply the runner writes `deployments/<deployment
id>/applied/` to the state bucket, with the same files as AWS: the release
coordinates, the exact Terraform inputs, the backend settings, the Terraform
version, the public outputs, a list of what exists outside the Terraform state,
and a README with that deployment's exact commands. It never contains a secret,
state, the run token or the enrolment challenge, and "Infrastructure installed"
is reported only after it was written. With that folder and the release bundle,
the customer runs `terraform init` and `terraform plan` with their own
credentials and is expected to see no changes: the configuration names no
identity. While `ejected.json` exists beside `applied/` the installer refuses
every run, in the approving terminal and in the build, and reports
`infrastructure_failed`. Health reports continue. OpenWork does not yet show
such a deployment as self-managed. Steps and required permissions:
`infra/managed-deployments/gcp/README.md#take-over-eject`.

### Remove

The installer never deletes a deployment. The customer takes it over, exports
the database, runs `terraform apply -var allow_destroy=true` (turns off
deletion protection), `terraform destroy -var allow_destroy=true`, and deletes
what `unmanaged.json` lists: the image repository, the five service accounts,
the custom role and, last, the state bucket. Not yet run end to end on a live
project.

## Limits

- Azure remains unsupported. GCP code and offline validation do not prove a
  live deployment or publication; those are required before rollout.
- Shared accounts (existing VPC): the runner may only create security groups
  in the chosen VPC and change groups tagged with its deployment, services
  named with its prefix in the chosen cluster, and its own load balancer,
  database, secrets, roles and logs. A few AWS create calls cannot be scoped
  (registering task definitions, requesting certificates, Cloud Map
  namespaces); they create new resources and cannot change existing ones.
- The existing-VPC option still creates its own internet-facing load balancer;
  attaching to a shared load balancer is not offered yet.
- No alert notifications yet: health is shown in OpenWork, not emailed.
- Outbound email is SMTP only, AWS only, and set after installation under
  **Edit configuration**; the create form and the Google Cloud installer have
  no mail inputs. Without it Den reports Email as "Not set up" and saves
  invitations without sending them.
- Single NAT gateway and single-AZ database at the small size (cost over HA).
