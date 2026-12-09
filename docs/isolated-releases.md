# Isolated releases

An isolated release is a versioned build of one approved commit that one deployment opts into.
It leaves stable releases and defaults unchanged.
Use it when a deployment needs a fix before the next stable release and there is a tested path back to stable.
Use the normal stable path for a general rollout, when the deployment can wait, or when the return path is not proven.

## Status

| Area | What exists today | What does not exist |
| --- | --- | --- |
| Plan | Checks version order, resolves the source SHA and evaluates the workflow ref filters stored at that commit. | No refs are created or pushed. |
| Manifest | Defines the complete inventory and verifies local artifact bytes against it. | The tooling does not build or publish artifacts. |
| Rehearsal | Simulates publication, assignment, rollback and return in a local file store. | No real deployments are assigned or changed. |
| Helm | Produces a values overlay and provides helpers for checking rendered tags and observed image digests. | The chart does not pin image digests. |
| Migration preflight | Compares migration journals from two local Git revisions. | It does not inspect databases or execute migrations. |
| Managed deployments | A test pins that the atomic provider-wide release setting rejects isolated versions. | Den has no per-deployment release assignment. The legacy fallback settings still parse prerelease versions. |
| Desktop | IT-managed update mode supports direct software distribution. | There is no isolated desktop update feed. |

Nothing in `scripts/release/isolated.mjs` publishes, tags or deploys.

## Rules

- Resolve a source ref once and use the full SHA of one approved commit for every build, so a moving ref cannot change what ships.
- Use `X.Y.Z-iso.N`, with a positive sequence and the unreleased stable successor `X.Y.Z`, so current stable sorts below isolated and isolated sorts below its successor.
- Reserve `isolated/<version>` and never use a `v`-prefixed tag, which matches the stable and enterprise publishers and can move the `latest` image tag when images publish.
- Keep identifying details out of versions, refs, deployment IDs and commit text, since those values can appear in public records.
- Keep requester and approver separate so someone other than the requester reviews the change.
- Keep every existing signing and approval gate in force so the isolated scope does not weaken release controls.
- Do not ship a migration absent from the stable line unless the return path is proven, because stable must recognize the history that the deployment has applied.

See the tag filters in [the app publisher](../.github/workflows/release-macos-aarch64.yml)
and the `latest` rule in [the enterprise image publisher](../.github/workflows/publish-ee-images.yml).

## The release manifest

[`manifest.mjs`](../scripts/release/isolated/manifest.mjs) defines the JSON inventory.
It records the version, reserved tag name, source SHA and stable successor.
Every required component ID appears exactly once:

| Group | Contents |
| --- | --- |
| `images` | Every enterprise image from [the image inventory](../.github/scripts/ee-image-inputs.mjs). |
| `chart` | The `openwork-ee` Helm chart. |
| `managed/aws` | The AWS installer bundle and template. |
| `managed/gcp` | The GCP installer bundle and template. |
| `desktop/mac` | Enterprise installers, archives, blockmaps and the update manifest. |
| `desktop/win` | Enterprise installers, blockmaps and the update manifest. |
| `desktop/linux` | Enterprise AppImages, archives and update manifests. |
| `runtime` | OpenCode v1 and v2 version pins. |

An artifact entry records `id`, `version`, `sourceSha` and a `sha256:` digest.
Chart and image entries can also record `repository`.
A runtime entry uses `pin` with a nonempty version string, rather than an artifact digest.
An excluded component uses `notApplicable` with a reason of at least 10 characters after trimming.
Each group outside `runtime` must contain all artifacts or all exclusions.
Images and chart must be included together, and at least one group must contain artifacts.

A component that declares a different version or SHA fails validation.
Substituted bytes fail digest verification against the recorded inventory.
Those checks do not prove that bytes came from the declared commit.
Use the reviewed build provenance to establish that link before accepting the manifest.

## Procedure

Run local commands from the repository root. Example versions and filenames are placeholders.
Steps 1 to 4 are local preparation. Do not publish artifacts or start a real opt-in until the staging rehearsal is recorded and an independent approver has signed off (see [Approval before a real isolated release](#approval-before-a-real-isolated-release)).
The examples assume `PROPOSED_VERSION`, `APPROVED_SHA` and `CURRENT_STABLE` hold the chosen isolated version,
full approved commit SHA and highest released stable version.

1. **Plan.** Check the version, and check the reserved ref against the workflow files stored at the source commit.

   ```sh
   node scripts/release/isolated.mjs plan --version "$PROPOSED_VERSION" --sha "$APPROVED_SHA" --stable "$CURRENT_STABLE"
   ```

   Pass `--ref` instead of `--sha` to resolve a local ref once, then use only the resulting SHA.
   The commit must exist in the local repository, because `plan` reads `.github/workflows` at that commit and fails if it cannot.
   `plan` does not check that the commit was approved.
   Repeat `--stable` to give several released versions, or omit it to read local stable tags.
   Confirm that the stable version inputs are current before relying on the result.
   Stop if a tag or branch with the reserved name would trigger a workflow or if the check cannot read its trigger syntax.

2. **Build and collect artifacts.** This step is outside the tooling today.
   Use existing reviewed build paths from the approved SHA and keep their signing and approval gates.
   Do not use a publisher or promotion path that moves stable defaults or `latest`.
   Create `isolated-manifest.json` with `buildManifest` from [`manifest.mjs`](../scripts/release/isolated/manifest.mjs), covering every ID that `requiredComponentIds()` returns. The command line verifies a manifest and does not generate one.
   For each image, record the OCI index or manifest digest that the registry reports, and store those exact index or manifest bytes as the artifact. An image archive hashes to a different value.
   Under `artifacts`, put each artifact's bytes at the path named by its component ID.
   For example, the file for `chart/openwork-ee` is `artifacts/chart/openwork-ee`.

3. **Verify.** Check the manifest and the collected bytes before using them.

   ```sh
   node scripts/release/isolated.mjs verify --manifest isolated-manifest.json --artifacts artifacts
   ```

   Stop on a missing file, a digest mismatch or a manifest error.
   Record the reported manifest digest with the approved SHA.

4. **Rehearse locally.** Use a new or empty directory if keeping the fixture records.

   ```sh
   node scripts/release/isolated.mjs rehearse --store rehearsal-store
   ```

   Omit `--store` to use a temporary directory that the command removes on exit.
   The rehearsal uses synthetic artifacts and deployments, including a stable control deployment.
   It checks an interrupted publication, separate opt-ins, rollback and return to stable.
   It is not evidence of a real publish, registry push or deployment.

5. **Self-deployed Helm opt-in.** After approval and staging verification, use the reviewed chart and image set for the target deployment.

   ```sh
   node scripts/release/isolated.mjs helm-values --manifest isolated-manifest.json > isolated-values.yaml
   ```

   Use the [usual Helm upgrade](../packaging/helm/openwork-ee/README.md#install) for that deployment.
   Keep the complete deployment values and add `-f isolated-values.yaml` after the normal values files.
   The overlay sets `image.tag` and does not select a chart or set image digests.
   Before upgrading, render the intended chart and values and check every enabled release image against its manifest repository and isolated tag.
   For example, if `RELEASE_NAME` is the existing release and `REVIEWED_CHART` is the path to the verified chart package, the operator can run:

   ```sh
   helm upgrade "$RELEASE_NAME" "$REVIEWED_CHART" -f values.prod.yaml -f isolated-values.yaml
   ```

   Use the normal namespace and other required settings for the target deployment.
   After upgrading, check the running image digests against the manifest and verify deployment health.
   A runtime can report the digest of one platform image instead of the multi-platform index. Accept it only after confirming that it belongs to the approved index, and pass that mapping as `platformDigests` to `verifyDeployedDigests`.
   For a mirrored registry, pass the mirror names as `repositoryMap`. A render in which no approved image is found fails the check.
   If an expected image is absent or cannot be matched to its manifest entry, stop.
   The checks in [`selfhost.mjs`](../scripts/release/isolated/selfhost.mjs) compare matching image references supplied to them.
   They do not query the cluster or check that every expected image was supplied.
   Commands that talk to a cluster belong to the operator and are not run by this tooling.

6. **Managed deployment opt-in.** This is not available in Den today.
   The [managed release setting](managed-deployments.md#stable-release-currency) is provider-wide. Its atomic form accepts stable versions only, and the [Den guard test](../ee/apps/den-api/test/isolated-release-guards.test.ts) pins that for both providers.
   The legacy fallback settings can parse a prerelease version, and they are provider-wide too.
   Do not change either provider-wide setting to target one deployment.
   A managed opt-in needs a per-deployment assignment path that has not been built.

7. **Desktop.** There is no isolated feed, and the targeted stable updater rejects an isolated target.
   For an approved build, distribute the signed installer directly to the intended devices through the existing IT distribution path.
   Use [IT-managed updates](../packages/docs/start-here/enterprise-desktop-deployment.mdx#managing-desktop-updates) on supported releases when IT controls delivery.
   The setting disables in-app updates. It does not select or deliver a build.

`plan`, `verify`, `rehearse` and `preflight-return` also accept `--json`.

## Rollback

Before opting in, record the last known good release and its deployment settings.
If verification fails, restore that release on the affected deployment only.
For Helm, use the recorded chart and complete values, including the prior overlay only if the last known good release was isolated.
Do not reuse saved values that still contain the failed image tag.
Verify the restored version, image digests and health. Do not change shared defaults.

In the local model, each assignment, rollback and return requires an approval that names the action, deployment, target version and the deployment record revision it was granted against, so it cannot be reused for another step.
Rollback also requires a last known good release.
It refuses a missing or changed isolated manifest, missing or changed artifact bytes, and a stale deployment revision.
A successful rollback clears the last known good slot so a second rollback cannot switch back to the failed release.
The local rollback changes a record, not a live deployment or its schema.
Do not put old code back over a changed schema without a tested recovery plan.

## Return to stable

Wait for the stable successor that contains the fix, or a later stable release that contains it.
Use the approved SHA of the installed isolated commit and the tag of that stable release. Fetch the tag first.
For example, with `STABLE_VERSION` set to the stable release version:

```sh
node scripts/release/isolated.mjs preflight-return --isolated "$APPROVED_SHA" --stable "v$STABLE_VERSION"
```

A tag name is read from `refs/tags`, so a branch with the same name cannot stand in for it.

The command reads [`_journal.json`](../ee/packages/den-db/drizzle/meta/_journal.json) at both revisions.
It compares migration indexes, tags and timestamps. It does not compare SQL hashes or live migration receipts.

| Result | Meaning and next step |
| --- | --- |
| `identical` | The journal entries match. Confirm the running migration state and proceed with the reviewed stable update. |
| `stable-ahead` | The isolated journal is an exact prefix of stable. Test the added migrations in staging, then use the normal stable upgrade. |
| `isolated-ahead` | Stable is missing migrations present in isolated. Stop and wait for a stable release that includes the matching history. |
| `divergent` | The two journals disagree at an index. Stop and review a migration recovery plan before attempting any return. |
| `unreadable` | A journal could not be read at one or both revisions. Fetch the missing revision and run the command again. |

For Helm, upgrade to the reviewed stable chart with the full stable values and no isolated overlay or saved isolated tag.
For desktop, deploy the stable update through the active update mode. IT-managed devices still need direct distribution.
For managed deployments, use the normal approved stable update path once per-deployment isolated support exists.
Verify the version actually running, the relevant image digests, migration completion and health.
Check that the control deployment and stable defaults did not change as a result of the isolated procedure.
Keep isolated artifacts while any deployment uses them or lists them as last known good.
Clean up only after return is verified, those references are gone and the applicable retention rules allow it.

## Approval before a real isolated release

This document does not authorize a release.
Before any real isolated release, rehearse publication, opt-in, rollback and return on staging using the intended distribution path.
Record the reason, opaque target deployment ID, approved SHA, version, requester and independent approver.
Attach the manifest digest, staging results and return plan to that record.
Follow the post-hoc review in [Emergency changes](EMERGENCY-CHANGES.md): an independent reviewer signs off within one business day, links the incident or reason, and closes the review issue.
The local tooling does not create that issue or replace the review.

## Checks that keep stable unchanged

- [`cli.test.mjs`](../scripts/release/isolated/cli.test.mjs) checks the local command contract, inventory path checks and the full rehearsal.
- [`identity.test.mjs`](../scripts/release/isolated/identity.test.mjs) checks the version window, numeric sequence order and separation from stable tag names.
- [`triggers.test.mjs`](../scripts/release/isolated/triggers.test.mjs) checks workflow filters for the isolated ref as a tag and branch and confirms stable tag routing.
- [`manifest.test.mjs`](../scripts/release/isolated/manifest.test.mjs) checks group completeness, commit and version consistency, and artifact digests.
- [`migrations.test.mjs`](../scripts/release/isolated/migrations.test.mjs) checks all four return states and rejects invalid journal or revision input.
- [`selfhost.test.mjs`](../scripts/release/isolated/selfhost.test.mjs) renders the chart to check stable defaults, opt-in tags, restored rendering and digest comparison.
- [`store.test.mjs`](../scripts/release/isolated/store.test.mjs) checks that artifacts and manifests cannot be overwritten, stale writes fail and stable defaults are read-only.
- [`lane.test.mjs`](../scripts/release/isolated/lane.test.mjs) checks that rehearsal transitions leave the stable defaults and control deployment unchanged byte for byte.
- [`desktop-ordering.test.mjs`](../scripts/release/isolated/desktop-ordering.test.mjs) checks that the targeted stable updater accepts the successor and refuses an isolated target.
- [`isolated-release-guards.test.ts`](../ee/apps/den-api/test/isolated-release-guards.test.ts) checks provider-wide stable defaults, legacy fallback behavior and managed version ordering.
