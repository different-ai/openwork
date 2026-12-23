# Hand off an existing Helm release to GitOps

Keep the installed release. The first GitOps reconciliation should be a no-op or
an in-place Helm upgrade, not a new install or a change in chart version. Use
[the README](README.md) for the `existing` render/diff workflow.

## 1. Capture the baseline

- Identify the cluster context, Helm release name, target and release-storage
  namespaces, storage driver, current revision, and exact chart version or digest.
  Use Helm status/history; stop if the release is pending or unhealthy.
- Recover the source values and their precedence. Compare them with the user values
  from `helm get values`; use `--all` only to inspect effective defaults. Record
  image digests and preserve any post-renderer, capabilities, and hook settings.
- Save the current Helm manifest, hooks, and values in restricted storage. These
  outputs and diffs can contain credentials. Keep secret material out of Git and
  logs; preserve existing Secret names, keys, and their current owner.

## 2. Prove parity before enabling reconciliation

- Stage the GitOps definition suspended or with automated sync off. Use a
  controller that can upgrade the same Helm release in the same storage. Set the
  release identity explicitly; do not rely on controller naming defaults. A
  controller that only templates Helm and applies YAML is not a Helm takeover.
- Run the README's `existing` render/diff for the staged inputs. Compare against
  Helm's stored manifest and then against live resources using a read-only diff.
  Use upgrade semantics and the target cluster's capabilities. Review hooks
  separately; a clean workload diff does not rule out migration hook execution.
- Require the same resource identities, selectors, images, config and Secret
  references, PVC bindings, and routing. Distinguish API defaults and controller
  status from drift; stop on unexplained changes, replacement, or pruning. Check
  backups and schema compatibility before allowing any migration hook to run.

## 3. Switch the writer and verify

- Freeze the old CI/manual deployment path and verify there is no upgrade in
  flight. Enable just the GitOps writer for one supervised reconcile. Do not use
  install, uninstall, force/replace, or run Helm upgrades alongside the controller.
- Confirm the controller found the existing release and Helm history continues
  under the same identity. Check rollout health, endpoints, and application smoke
  tests. If revisions advanced, check hook results and the expected live diff.
- Once healthy, leave GitOps as the only writer. Make subsequent changes in Git.

## Recovery

Suspend GitOps and confirm reconciliation has stopped before allowing another
writer. If nothing changed, restore the old deployment path. If Helm advanced,
inspect the failed revision and hook results. Reconcile known-good inputs or, if
schema and data compatibility permit, roll back to the recorded Helm revision
with GitOps still suspended. A Helm rollback does not undo database migrations;
if one ran, follow the database recovery plan before changing workloads. Verify
health and align Git to the recovered state before resuming a single writer.
