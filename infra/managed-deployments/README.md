# Managed deployments: customer-cloud installers

OpenWork installed in a customer's own cloud account, launched and monitored
from hosted OpenWork. AWS uses CloudFormation/CodeBuild; GCP adds a
customer-approved installer that runs as a Cloud Build build in the customer's
project, and a Cloud Run platform, behind the
default-off `managedDeployments` rollout, shared with AWS and the deployment
agent tools. Azure remains unsupported.
GCP offline validation is not a live-install or publication receipt; do not
roll it out before those gates pass.

```
contract/            Provider-neutral Terraform contract (inputs, naming, outputs)
aws/
  bootstrap/         CloudFormation the customer approves: runner + state only
  runner/            Installer run inside the customer's account (CodeBuild)
  health/            Read-only health agent (Lambda) reporting to OpenWork
  terraform/         AWS root: contract + network + shared platform + health agent
    modules/network/       AWS network building block
    modules/health-agent/  AWS health agent building block
gcp/
  bootstrap/         Customer approval tutorial (immutable GCS artifact)
  runner/            Approval and bootstrap, then the Terraform runner in Cloud Build
  health/            Read-only Cloud Run health job
  terraform/         Cloud Run, Cloud SQL, HTTPS load balancer, DNS and secrets
  README.md          GCP permission, identity, state and rollout gates
tools/               Release build and publication (provider argument)
tests/               Installer, runner and health agent tests
```

## Included AI Gateway in the AWS managed runtime

AWS and Google Cloud roots consume native Terraform modules **directly**, not
Helm. The AWS `gateway` runtime profile includes the existing native AI/model
Gateway with Den, the headless runner and Workbot. Only computers are optional.
Its HTTPS hostname defaults to `models.<domain_name>`. This is the
`openwork-inference` service, not OpenWork Web's `den-gateway` or Den API's MCP
gateway. See [the AI Gateway guide](../terraform/AI_GATEWAY.md).

The root's default `legacy` profile preserves previous installations and image
inventories. Moving an existing installation to `gateway` requires an explicit,
customer-approved run of a template and complete image inventory that have the
profile: a version-increasing Update, or, when the installed release is the
published one and `managedDeploymentConfigUpdates` is on, a configuration change
that re-runs that release. GCP keeps its legacy behavior. Offline plans are not live
qualification; Gateway infrastructure health alone does not prove model access.

## Stable installer candidate verification

`Managed Stable Installer` discovers the published stable release through GitHub's
latest-release API and resolves its tag to a commit. AWS candidates must contain
**all five** runtime images: `den_api`, `den_web`, `headless_runner`, `workbot`, and
`ai_gateway` (published as `openwork-inference`, not `openwork-den-gateway`). Each
stable version tag must exist; preparation selects its unique Linux/amd64 manifest,
re-reads the digest, then checks the pulled image's digest, platform, OCI revision
and repository source against that published stable commit. A missing or stale
runner/Gateway image fails preparation; there is no `dev`/`latest` fallback.
Packaging supplies both `--image-pins` and AWS `--include-assistants`, so a legacy
two-/four-image bundle cannot silently become a new AWS candidate. GCP retains its
core pair and the builder's separately pinned Python health image.

Run the dependency-free helper tests with Node 24:

```sh
node --test .github/scripts/managed-stable-release.test.mjs .github/scripts/managed-stable-release-smoke.test.mjs
RELEASE_DIRECTORY=dist/managed-stable node .github/scripts/managed-stable-release-smoke.mjs
```

The smoke command needs Docker and an already prepared `candidate.json`. It
bootstraps a fresh local MySQL database, starts all five exact AWS images in
production mode with Gateway enabled and HTTPS public-origin configuration, and
checks every service's health plus the AI Gateway's database-backed `/ready`.
The runner boots keyless with the managed Gateway profile's OpenAI protocol,
Gateway origin and model sentinel: no global model/upstream API credential is
injected. Den includes runner/Workbot wiring, the Slack worker and Automations.
Computers are explicitly off and require no computer key or snapshot. No model
generation is requested. Only ephemeral loopback ports and unique
`exp-managed-release-*` resources are used; containers, the database volume and
network are removed even on failure. GCP smoke continues to start only its core
Den pair. Every health probe is repeated with all five AWS services still running;
an earlier service dying or being OOM-killed cannot pass. Docker needs enough
memory for the whole stack concurrently, not only an individual service.

This is boot, migration, health and database-readiness evidence. Public HTTPS
origins are configuration fixtures, not a TLS or cross-service roundtrip proof.
The smoke does **not** qualify public HTTPS/DNS/certificates, member-scoped model
access, Slack processing, real-cloud fresh installation or approved Update. Those
remain separate qualification requirements.

Preparation and smoke never publish or change installer defaults. Promotion still
requires exact-byte real-cloud fresh-install **and** approved-Update review, the
dedicated non-self-review approval environment, explicit opt-in and serialized
expected-current checks. An existing immutable installer version cannot be reused
with different bundle bytes: if an older two-image candidate was already published
under that version, stop and obtain a separately approved new release version;
never overwrite its objects or bypass the promotion review.

## AWS shared-module adoption

The AWS root consumes `infra/terraform/modules/openwork-aws-ecs`. The former
operational frozen copy is removed. The release includes the shared module's
operational Terraform files **and `migration.py`**, byte-checked against the
source; module-local file references must resolve inside the payload allowlist.
Tests/examples/state/plans/credentials are never release payloads.

### Approval and maintenance window

**Existing customers must approve the new CloudFormation template with
`CAPABILITY_NAMED_IAM` through Den's generated Update handoff before adoption.**
Review the changed permissions: the runner may create/update/invoke only this
deployment's migration Lambda, manage its narrowly named role and log group,
and pass that role only to Lambda. The Lambda can start only the owned migration
family in the chosen cluster and pass only the two ECS roles. No administrator
policy or `ecs:DeregisterTaskDefinition` on `*` is added. A prior template approval
is not approval for these additional resources.

The first adoption deliberately has downtime. Before Terraform can invoke its
single migration step, the runner reads installed service state and **live
primary and rollback task definitions**. If any is migration-capable, it disables
rollback and scales only the two owned services to zero. It waits for zero
service counts AND actual STOPPED task status, including pending/draining tasks
in those task families. Unknown state, a resumed service or timeout fails closed.
It does not stop unrelated tasks in a shared cluster. Exclusive installer/schema
ownership is required; do not run manual legacy tasks or another Terraform
coordinator during maintenance. A customer who wants to run Terraform themselves
takes the deployment over after a run has finished, never during one: see
[Take over (eject)](#take-over-eject).

After draining, the runner refreshes/replans and checks protected resources again.
This records desired-count restoration, so only the new migration-gated API-only
rollout can end maintenance. Failed migration/apply leaves maintenance in place;
inspect the actual migration task before a deliberate retry. Never restore a
legacy migration-capable revision automatically or rotate DB credentials as a
fencing shortcut.

### TLS ordering, secrets and retained revisions

The shared module owns the portable safety primitives:

1. All new API, web and standalone migration definitions include CA setup and a
   credential-free strict-TLS configuration check **before Node starts**.
2. In managed compatibility mode, CA-capable definitions precede strict
   SecretVersion promotion. Unlike the former online CA-only phase, the first
   adoption has already stopped old tasks; no new application replica is started
   before migration. Managed API/web rollback is disabled, so a historical no-CA
   revision cannot restart against a strict URL on an automatic failed rollout.
3. The native Lambda invocation runs one strict-TLS migration task and requires
   explicit exit zero with the intended image before API/web services roll out.
4. After apply, the runner forces both intended strict revisions and requires a
   single COMPLETED primary deployment on each, not just healthy old replicas.
   Failed waits fail the run; this is not an atomic multi-service transaction.

Managed installs explicitly set **`write_only_secrets=false` and
`managed_legacy_secrets=true`**, for existing and new managed deployments. Direct
users still default to write-only. There is no automatic mode conversion or key
rotation. The old `app` seed version is preserved; the existing strict `tls`
version moves to `tls[0]` without recreating it or demoting AWSCURRENT. Fresh
managed installs create the legacy seed first, but no client consumes its accept
URL: the strict current version precedes the migrator and services. The runner's
exception permits only known, exact accept-to-strict promotion with every other
secret/credential unchanged; unknowns and protected deletes/replacements fail
closed. Existing encrypted state history remains customer-owned, not purged.

Changing the module's **source directory does not change `module.platform`**.
RDS, secret parents, ALB and cluster keep their addresses/physical identities.
Native moves preserve unindexed legacy random-password values and the strict
SecretVersion. Old `api`/`web` definition addresses are forgotten without destroy;
retained `api_ca`/`web_ca` move to stable `api_v1`/`web_v1`. New core definitions,
including `migrate_v1`, use `skip_destroy=true` from creation. The installer never
deregisters retained revisions. Historical pre-TLS/migrating revisions may remain
ACTIVE: **never start them manually**. Decommissioning must inventory and remove
owned retained definitions only after services are destroyed.

The executable managed root upgrades AWS **5.100.0 to 6.69.1** and random
**3.7.2 to 3.9.1**, with committed Linux/macOS lock checksums; archive remains
2.8.1 and HTTP 3.6.2. Provider state normalization/ForceNew is an upgrade risk:
the protected plan guard must refuse any data-bearing replacement. Synthetic
native state tests verify address/value preservation, not a real v5-state/v6
provider upgrade. That requires the separate live Update proof.

### New-version Update and test handoff

Den intentionally rejects same-version Update; Retry is not Update. That rule
lives only in Den's launch route and dashboard. The installer never compared versions: the
bootstrap checks that the bundle matches its `OPENWORK_VERSION`, and a new
`RunId` is what starts a run. Den may therefore re-run the installed release
with changed parameters (a configuration change, feature
`managedDeploymentConfigUpdates`); the runner's refusal to delete or replace
data-bearing resources applies to that run as to any other. For an
isolated test-only newer installer version using a verified existing application
pair, build with `--image-pins <approved-json-file>` containing `den_api`
and `den_web` fixed-repository Linux/amd64 digests (plus both assistant images
when opting into the profile below). The builder re-verifies every supplied
image through the registry. The release stores those pins; the runner passes
them to the shared module rather than inventing a tag for the test version.
Ordinary known release versions retain their built-in immutable image pair.
No production publication or hosted configuration change is part of offline work.

The later authorized harness must use an isolated Den: published baseline ->
new-version **real Update** and IAM re-approval -> preserved DB/data/session/core
secret fingerprints, one migration and API-only replicas -> fresh install ->
destroy and independent absence verification. Record actual immutable artifact
hashes, version and image identities. A local/mock pass is not that live receipt.

`tls_task_revision` remains an optional non-secret root input, empty by default;
it feeds `OPENWORK_MANAGED_TASK_REVISION`. For a controlled second-update fixture,
copy `tests/second-update_override.tf` into `aws/terraform/` before ordinary build.
Never ship that fixture in production or use administrator ECS mutation as proof.

## Gateway-backed AWS runtime (qualification required)

The `gateway` profile includes Den API/web, AI Gateway, one headless runner,
Workbot at `https://chat.<domain_name>`, Slack processing and Automations.
All agent model requests use the existing member-authorized Gateway path; the
runner receives no global upstream model key. Configure upstream providers,
model grants and the organization default inside the installed Den after setup.
Gateway availability is not proof that a provider or member model grant exists.

The hosted creation and approved-Update controls require
`managedDeploymentAssistants` (cloud only, off), as well as `managedDeployments`.
With the runtime flag enabled, new UI installations use `gateway`. Existing
records with no profile remain `legacy` until an explicit approved upgrade;
turning either flag off blocks new approvals, not running services or
authenticated health reports. GCP does not receive the new runtime profile.

The installer supports the module-managed runner, not its `external_url` fleet
mode. Sandbox provisioning alone is **optional**: Workbot, Slack replies and
connector-based Automations can run with computer provider `off`, the default.
Daytona is preferred when enabled; Freestyle remains supported. Daytona requires
an explicit snapshot and allows API URL/target configuration. **Both providers
execute computers in their cloud, outside the customer's AWS account.**
Slack processing does not create a Slack app or complete OAuth: the customer
still configures the app and connection in the installed Den.

The Daytona API URL and target are empty unless Daytona computers are selected;
the runner then falls back to Daytona's public endpoint and `us`. With the
computer provider `off` nothing in the deployment refers to Daytona.

### Outbound email

`EmailFrom`, `SmtpHost`, `SmtpPort`, `SmtpSecure` and
`SmtpCredentialsSecretArn` are empty by default, which leaves mail off. The
credential is a customer-created Secrets Manager secret in the same account and
region with JSON keys `username` and `password`; the root passes it to the
platform module as `extra_secrets` references, so ECS reads it at task start
and no password enters Terraform state or the installer's parameters.

Enabling a provider is infrastructure configuration, not a member permission
grant. Use the installed Den's normal operator controls for intended members'
computer use; kill switches and operator locks still win. Freestyle expects the
prepared computer snapshot matching the pinned runner release in that provider
account. Build that release's normal computer recipe before first use; the AWS
installer does not build external images. Provider `off` requires neither a
computer snapshot nor a provider key. The isolated proof found this missing
Freestyle prerequisite, retained the failed turn, prepared the exact `.67` recipe
in a new private test snapshot, deleted its builder, then used a fresh UI command.

### Customer-owned key references

For the Gateway profile, upstream model credentials belong in the installed
Den's existing encrypted provider workflow—not hosted Den, Terraform inputs,
CloudFormation, URLs or logs. Existing Gateway authorization is unchanged.

Only an enabled computer provider needs a customer-owned plain-string Secrets
Manager secret in the target account and region. Supply its full ARN, never the
value. The supported reference uses the AWS-managed Secrets Manager encryption
key; customer-managed KMS keys need separately reviewed decrypt grants. Hosted
Den stores only the reference. ECS injects the value; Terraform and the installer
do not read or copy it into state. Provider `off` requires no computer secret or
snapshot. Legacy model-reference inputs remain compatible only with `legacy`;
they are ignored and not injected in the Gateway profile.

Generated runner, Workbot and core secrets remain state-backed. Protect encrypted
customer state and all retained versions. Preserve customer computer secrets
through updates; changing a secret's current version requires an approved task
rollout before running tasks consume it. Rotation is not automatic.

### Images, approval and update behaviour

Build complete AWS runtime releases with `--include-assistants`, or pass
`--image-pins <approved-json-file>` containing all five fixed-repository
Linux/amd64 digest pins: `den_api`, `den_web`, `headless_runner`, `workbot`,
`ai_gateway` (published as `openwork-inference`). Gateway requires all five.
Explicit legacy core-pair/four-image inventories remain accepted for legacy
rebuilds only. Partial inventories and mutable tags are refused. GCP retains its
existing core pair plus health image inventory.

**Re-approve the regenerated CloudFormation template before enabling or updating
these services.** The additional grants cover deployment-scoped EFS, runner
secrets, AWS Backup, the backup role, and the existing ECS/ALB/Service Connect
resources. Use Den's version-increasing Update handoff: review IAM with
`CAPABILITY_NAMED_IAM`, update the installer stack, and only then let its CodeBuild
run plan/apply. Never run the expanded Terraform payload using an old approved
role. While the installer manages a deployment, its protected-resource guard is
not weakened or bypassed: the installer refuses to remove the runner disk,
secrets or backup protection. A customer who has
[taken the deployment over](#take-over-eject) runs Terraform under their own
review, without that guard.

There is one runner task and one SQLite database on encrypted EFS at `/var/data`.
**Every runner task-definition rollout stops the old task before starting the new
one** (`minimum_healthy_percent=0`, `maximum_percent=100`). There is no turn-drain
protocol in this change. Running Workbot/Slack turns and headless Automations may
be interrupted; callers must inspect their actual outcome before deliberately
retrying any tool action. Chat and headless execution are unavailable until the
replacement runner is ready. Plan a maintenance window, stop sending new turns
and let known active runs finish before approving an update. The installer does
not force an additional runner restart during the core Den strict-TLS redeploy.

Runner, Workbot and AI Gateway task definitions use retained revisions, like the
core services. Legacy task-definition addresses are declaratively forgotten with
`destroy=false`, then adopted at versioned addresses with `skip_destroy=true`.
Merely changing `skip_destroy` during a replacement does not protect an old
false-valued state. Physical families, service addresses and data identities are
unchanged. No wildcard task-definition deregistration permission is added.
Retained revisions must be inventoried and explicitly cleaned up when the
installation is decommissioned; they are not proof of an active running task.

Enabling Workbot expands the ACM certificate with `chat.<domain_name>`; the
Gateway profile also adds `models.<domain_name>`. The module validates the replacement certificate before
switching the HTTPS listener, then retires the old certificate. An already-issued
certificate is not sent through the failed-certificate retry replacement path.
The saved-plan guard continues to protect data-bearing resources. This ordering
must still be observed on a real managed Update; a native/mock plan is not an
outage-free certificate-rotation receipt.

### Conversation disk protection and health

A managed runner opts into daily AWS Backup of its EFS file system with seven-day
retention, an encrypted deployment-specific vault and a narrowly scoped backup
role. This adds cost. Recovery points are retained rather than force-deleted.
Backups are filesystem recovery points, not a claimed application-consistent
SQLite export or a tested restore procedure. Restore to a separate file system
and validate the SQLite database, conversation history and files before any
manual recovery; restoration is not automated by the installer.

Optional content-free checks cover runner service counts, Workbot HTTPS, EFS
availability/encryption/stored-byte count and the newest completed EFS recovery
point. No conversation content, file names, keys or logs leave the account. A new
vault without a completed recovery point is not reported as backed up; unavailable
or denied reads are unknown, never success. EFS has elastic capacity: its byte
count is usage, not a claim about free disk space.

### Live proof gate

No offline test, build, native Terraform test or plan qualifies this profile for
production publication. Qualify one **test account and isolated test release
bucket/channel**, never an existing customer install or production release
coordinates. Retain exact source and artifact/image identities and independent
observations for:

1. A baseline managed install without Workbot, followed by a newer approved
   release enabling it (including IAM re-approval and certificate handover).
2. Workbot answers a chat, the installed Slack assistant replies in a real thread,
   a real Automation completes headlessly, and a Freestyle command completes from
   a Workbot conversation.
3. A further version-increasing approved Update preserves conversations, core
   secret fingerprints and all four behaviours.
4. Saved, redacted evidence followed by destroy and an independent absence
   inventory, including retained state, recovery points and soft-deleted assets.

Until every required observation exists for the candidate under review, it is
**unqualified**, not ready. Keep individual `Passed`, `Failed` and `NotRun`
results distinct. Production installer promotion and hosted configuration are
separate operator actions and are not part of this change.

### Observed isolated qualification: 17 November 2026

An isolated test account used registry-verified OpenWork `0.18.67` application
digests and test-only installer versions `0.18.71` → `0.18.72`. These are not
production release coordinates. The overall application qualification **failed**:

| Observation | Result |
| --- | --- |
| Managed CloudFormation/CodeBuild fresh core install | Passed: six real milestones and successful customer CodeBuild |
| IAM-approved Update adding runner, Workbot and EFS/Backup | Passed: four intended services completed; core-secret fingerprints unchanged |
| Workbot certificate expansion on the already-live install | Passed: one listener certificate cutover, both certificates issued, zero API/database/web failures across 370 HTTPS samples |
| EFS encryption and backup | Passed: encrypted EFS; an encrypted recovery point completed with the configured backup role/vault; daily seven-day plan verified |
| Customer model/computer keys in Terraform state | Passed: the actual external key values were absent from raw state |
| Workbot chat | Failed: real UI login succeeded, but Send returned HTTP 403 `gateway_not_configured`; no turn was accepted |
| Scheduled headless Automation | Failed: scheduled Cloud/headless dispatch returned `provider_unavailable` at model selection |
| Slack assistant and Freestyle command | NotRun: no successful model turn yet; Slack app setup also remains required |
| Further `.77` forced runner/core Update | Passed: real matching CodeBuild/six milestones, intended revisions, preserved core secrets/EFS and certificate; 296 core HTTPS samples without failure |
| Post-`.77` rechecks | Passed: same-chat history/43, scheduled headless execution and new raw exit-0 Freestyle proof on the same verified VM; Slack remains NotRun |
| Scheduled daily backup occurrence | Passed: the actual configured daily plan completed an encrypted recovery point using its configured role |
| Restore | NotRun |
| Gateway-profile `.74` approved Update | Failed: replacing the old runner task definition attempted deregistration that scoped installer IAM deliberately does not authorize |
| Gateway-profile `.76` recovery Update | Passed: matching CodeBuild/six milestones, five intended revisions and actual pinned running-image digests; no global runner upstream key |
| `.76` certificate preservation | Passed: issued certificate unchanged, zero core HTTPS failures across 257 samples |
| Owner-scoped Gateway native completion | Passed: actual selected upstream model answered through its owner-only scoped Gateway alias; Gateway usage independently recorded |
| Gateway Workbot chat | Passed: real browser HTTP 202, completed model turn, matching rendered nonce/42 |
| Gateway scheduled headless Automation | Passed: actual scheduler trigger, cloud/headless engine, linked thread, nonce/42, model token usage and successful terminal event |
| Freestyle command | Passed after normal computer permission/snapshot setup: fresh actual UI request, matching raw bash/exit 0 and verified provider VM, repeated after `.77`; original failed turn retained |
| Slack thread | NotRun: developer sign-in/app setup was not completed; no placeholder connector/app created |
| Scoped cloud/provider teardown | Passed: normal Terraform plus exact retained cleanup; 114 original refs/29 detailed residual checks and 22 independent high-level checks found no remaining active/chargeable owned resources. Shared zone/original keys preserved. AWS terminal task/stack/NAT metadata may remain; local shutdown recorded separately |

These failures belong to the earlier legacy/direct configuration. The chosen
architecture is now the included Gateway profile, reusing existing runtime
policy unchanged. The proposed direct-model runtime change was cancelled before
implementation: no runtime PR or application images were created. A new immutable
test installer and an approved Gateway-profile Update on the same installation
must establish its own infrastructure and application evidence. Do not overwrite
these failures or count process/HTTPS/backup health as an inference completion.

## The contract every cloud implements

1. **Bootstrap** the customer approves in their own console. It creates only an
   installer identity, a runner and encrypted, retained Terraform state. AWS:
   CloudFormation quick-create. Azure: a "Deploy to Azure" ARM/Bicep template.
   GCP: a Cloud Shell approval that bootstraps and starts a Cloud Build build.
2. **Runner** that enrolls with a cloud identity proof, verifies the release
   checksum, runs `terraform plan` + `apply` against the cloud root, refuses to
   delete data-bearing resources, verifies services and HTTPS health, and reports
   the six milestones (`runner_connected` … `health_verified`).
3. **Terraform root** that calls `contract/` with neutral inputs and returns
   `web_url`, `api_url`, `setup_url`, `health_agent`. It composes network,
   platform and health-agent building blocks.
4. **Health agent** that runs every 5 minutes with read-only permissions and
   posts the same allowlisted report to `/v1/managed-deployments/:id/heartbeat`.
5. **Identity proof** the control plane can verify without stored secrets:
   AWS replays a signed STS `GetCallerIdentity`; GCP verifies a service-account
   ID token with exact audience and identity.

Cloud-specific target/account/network values never enter the neutral contract.
Both clouds use ordered milestones, allowlisted reports and customer-approved
updates. Reports keep working when a feature is killed; launches fail closed.

## Tune, take over and remove (AWS)

Everything lives beside the Terraform state in the customer's bucket. The
installer's role already reads and writes `deployments/<id>/*` and nothing else,
so none of this needs a new approval.

```
deployments/<id>/
  terraform.tfstate          Terraform state and its S3 lock file
  overrides.json             customer-owned, optional
  applied/                   written by the installer after every successful apply
    release.json             version, installerRevision (when above 1), bundle URL and SHA-256
    inputs.auto.tfvars.json  exactly what Terraform was given, overrides included, plus the trust roots it downloaded
    backend.tf.json          backend settings for this state
    terraform-version.json   version and the Linux download checksum
    outputs.json             non-sensitive outputs
    unmanaged.json           the bootstrap stack, retained task definitions and what `terraform destroy` leaves
    README.md                how to tune, take over and remove this deployment
  ejected.json               customer-written marker; the installer refuses to run
```

`applied/` never holds secrets, state, the run token or the enrolment challenge:
only references such as secret ARNs. The installer checks both run credentials
against every file before writing. "Infrastructure installed" is reported only
after the folder was written; if the write fails, the run fails and a retry
writes it. After a run that failed before that step, `applied/` still describes
the apply before it.

### Tune

A customer writes `deployments/<id>/overrides.json`. The next run they approve
(update, retry or configuration change) and every run after it applies the
file; hosted OpenWork has no separate "apply tuning now" action yet. The
installer reads it before anything changes, validates it and passes it to
Terraform as the one typed `overrides` variable in the same
`managed.auto.tfvars.json` (`aws/terraform/overrides.tf`). No file means the
inputs are exactly what they were before overrides existed.

| Key | Allowed | AWS meaning |
| --- | --- | --- |
| `api.cpu`, `api.memory`, `web.cpu`, `web.memory` | A Fargate size, not below the size profile | Task CPU units and MiB |
| `api.min_instances`, `web.min_instances` | 1 to 10 | ECS desired count |
| `api.max_instances`, `web.max_instances` | Equal to `min_instances` | AWS runs a fixed count; there is no autoscaling to bound |
| `database.tier` | `db.t4g.*`, `db.m6g.*`, `db.m7g.*`, `db.r6g.*`, `db.r7g.*` | RDS instance class; changing it restarts the database |
| `database.disk_size_gb` | Profile disk up to 4096 | Allocated storage; the autoscaling limit is at least twice it. A disk never shrinks: a plan that lowers the limit to the current disk or below is refused before apply |
| `database.high_availability` | `true` or `false` | RDS Multi-AZ |
| `extra_environment` | Up to 32 `OTEL_` variables | Added to Den API and web; names or URLs that carry credentials are refused |
| `log_retention_days` | A CloudWatch period from 7 days | Service, migration and health agent log groups |

Anything else is refused: unknown keys, the database engine version, deletion
protection, backups, secrets, images and the network. A refused file fails the
run at "AWS account and domain verified" with `infrastructure_failed`, before
Terraform runs; the CodeBuild log names each refused setting, never its value.
The Terraform variable repeats the same checks, fixed database settings are
merged after the overrides, and the plan guard still refuses data-bearing
deletes and replacements. A size or tier that AWS does not offer in the region
fails during apply, like any other AWS refusal.

### Take over (eject)

`applied/README.md` in the customer's bucket has the exact commands for that
deployment. In short: write `deployments/<id>/ejected.json`, download and check
the bundle named in `release.json`, unpack it with `umask 022`, install the
recorded Terraform version, copy `inputs.auto.tfvars.json` and `backend.tf.json`
(as `backend_override.tf.json`) into `infra/managed-deployments/aws/terraform/`,
then `terraform init -lockfile=readonly && terraform plan`. The plan is expected
to show no changes.

- **Marker.** While `ejected.json` exists the installer refuses every run right
  after the account check, changes nothing, and reports `infrastructure_failed`
  with the reason in the CodeBuild log. Health reports continue. Deleting the
  marker hands the deployment back: the next run applies the installer's inputs
  again. Hosted OpenWork does not yet show such a deployment as self-managed.
- **Plan determinism.** The only input Terraform fetched at plan time was the
  public RDS certificate bundle (`data.http.rds_ca`). The installer records the
  bytes that apply used as `database_ca_bundle`, so a later plan downloads
  nothing and embeds the same bytes. The two Lambda packages are built from
  bundle files: the migration package includes its file mode, which is why the
  bundle is unpacked with the default `umask 022` (the installer extracts it as
  0644).
- **Credentials.** The installer's role is usable only by its CodeBuild project
  and cannot delete. The customer plans with their own identity: read and write
  on `deployments/<id>/*`, read access to the deployment's resources and
  `secretsmanager:GetSecretValue` on the secrets that start with its `ow-…`
  name. Apply and destroy
  need to create, change and delete those resources. The state holds the
  database password and application keys.
- **After taking over** the installer's protected-resource guard no longer runs;
  the customer reviews every plan for the database, secrets, storage and network.

### Remove

Customer-run, with the same kit: take over, get a plan with no changes, turn
off RDS deletion protection, delete the recovery points of the runner's backup
vault if there is one, `terraform destroy`, then remove what `unmanaged.json`
lists (retained task definition revisions, the CloudFormation stack and its two
log groups, the final database snapshot once it is no longer needed) and delete
the state bucket last. A network the customer supplied is never removed.

### No orchestration lock on AWS

Google Cloud serializes a whole run with a retained `orchestration.lock` object
because several shells can run its installer at once. AWS has no such gap: the
runner role can be assumed only by its stack's CodeBuild project, that project
runs one build at a time (`ConcurrentBuildLimit: 1`) and cannot start builds
itself, and the role's fixed name means a second stack for the same deployment
cannot exist in the account. Every Terraform command also takes the S3 state
lock. A lock object would add one failure with no automatic recovery: a build
stopped by its timeout would block every later run until someone deleted the
lock by hand. `tests/test_aws_eject_overrides.py` fails if any of these
template properties changes.

### Not proven live

Unit tests, mocked Terraform tests and one real-Terraform test of the recorded
trust roots cover this offline. Still required on an isolated account, on the
exact release candidate: an install and an approved update that write
`applied/`; a takeover whose `terraform plan` shows no changes; an update with
an `overrides.json` (including a database tier change) and one with a refused
file; a run refused by `ejected.json`; and a removal that leaves nothing owned
behind. The credentials listed above are the expected minimum, not a tested
policy.

## Security model

- Dedicated account by default, or a validated existing network/cluster; only
  deployment-owned resources are mutable. No customer keys are stored by OpenWork.
- Release bundles and Terraform are SHA-256 verified before execution. Published
  files use immutable object versions; providers use the committed root lock.
- Customer state is encrypted, versioned, S3-native locked and retained when the
  bootstrap stack is deleted. Managed state still contains legacy secret values.
- Only the stack's CodeBuild project may assume its runner role. The launcher
  cannot override buildspec/image/privilege; the runner cannot create/start builds.
- The installer refuses data-bearing deletes/replacements, with only the exact
  TLS version transition above allowed, and has no destructive rollout. Tuning is
  an allowlist the installer validates; taking over is the customer's explicit,
  marked decision.
- Health reports contain only allowlisted check ids, states, counts and codes.
  No credentials, logs or customer data leave the account.

## Run the checks

```bash
(cd contract && terraform init -backend=false && terraform test)
(cd aws/terraform && terraform init -backend=false -lockfile=readonly && terraform validate && terraform test)
(cd gcp/terraform && terraform init -backend=false -lockfile=readonly && terraform validate && terraform test)
node aws/bootstrap/template.mjs
python3 -m unittest discover -s tests       # boto3/botocore 1.43.110
node --test tests/build-release.test.mjs tests/test_publish_*_release.mjs
```

Release and operator steps: `docs/managed-deployments.md`.
