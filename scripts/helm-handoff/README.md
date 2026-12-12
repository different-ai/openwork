# Rehearse an OpenWork Helm handoff

Use [existing release](existing.md) to keep the same installation or [parallel move](transition.md) to rehearse a new one. These are read-only checks, not a reconciler. Helm, GitOps or Differently remains the **one** writer. Never point a rehearsal at production storage. Run from the repository root with Python 3.10+, PyYAML 6 and Helm. Use the same Helm version for both renders. The examples below use a private working directory and operator-supplied paths, not checked-in deployment data.

## 1. Check the existing release before changing anything

```sh
umask 077
check=scripts/helm-handoff/handoff.py
helm template "$release" "$installed_chart" -n "$namespace" -f "$original_values" --is-upgrade > candidate.yaml
python3 "$check" adopt --release "$release" --namespace "$namespace" --context "$context" candidate.yaml
```

Use the exact chart, release name, namespace, Helm options and value layers in their original order. Include migration and test hooks. The command reads status, manifest and hooks for one deployed revision and rechecks status. It never takes ownership. For a controller without Helm release storage, use `python3 "$check" compare current.yaml candidate.yaml` against its complete desired render. A Differently cluster render includes `helm/values.yaml` and `helm/manifests.yaml`. Check that both sides include the same hooks. Keep the release namespace and destination identical even when absent from the YAML.

Exit 0 means the supplied objects match, 1 means differences or blocked inventory, 2 means the check could not run. Reports deliberately omit values and names. Review the detailed diff privately in your deployment tool. This is not a live object inventory: also check actual resources, secret versions, PVCs, post-renderers, migration ordering and ownership. Do not use a clean render to authorize pruning.

## 2. Prepare the next release separately

For a Differently stack, use a trusted setup file and a reviewed signed release. Run `differently chart check packaging/helm/openwork-ee` for the source contract. The following step reads the configured environment and registries. Do not apply a blocked plan.

```sh
differently diff --file differently.yaml -o json > plan.json
python3 "$check" lock plan.json --stack openwork > locks.json
helm template "$release" "$chart" -n "$namespace" -f "$values" -f locks.json --is-upgrade > proposed.yaml
python3 "$check" compare candidate.yaml proposed.yaml
```

Stop on a failed command. A release change normally produces a nonzero comparison. Review the differences before approving a new baseline. Keep the chart archive checksum, ordered values, overlay and plan together under change control. `lock` requires a stack change with resolved `images`; no-op plans can omit them. It does not verify feed signatures or approve the plan. Do not reuse an empty output file as an overlay. If using GitOps, review the **final** rendered manifests in its PR. With Differently as writer, include the overlay in the stack's Helm inputs and repeat the diff before applying. Never run both writers.

`imageLocks` maps each exact `repository:tag` to `sha256:` plus 64 lowercase hex digits. With the field omitted, the chart keeps component, global and appVersion fallback. With it present, missing references fail the render. Pinning changes pod templates, so do not mix it into a no-op adoption. Use a chart supporting locks; earlier charts may silently ignore this input. Do not carry overlapping old locks forward with `--reuse-values`.

## 3. Check the rehearsal against approved inputs

Record actual Helm manifests including hooks in `observed.yaml` in restricted storage. Obtain the expected **archive** SHA-256 (not the OCI manifest digest) independently from the verified release. Prepare local JSON snapshots:

* `expected.json` and `observed.json`: same anonymous personas mapped to the relevant `GET /v1/org` response fields. For example `{"member":{"features":{"preview":false},"currentMember":{"role":"member","permissions":[]}}}`. Capture at least a pilot and a regular member after fresh sign-in. Use `behavior expected.json observed.json` for this check alone. Verify the intended organization separately.
* `inventory.json`: independently inventory source and target using stable opaque keys, not titles, raw exports or target database IDs. Use `inventory inventory.json` to check just the mapping. Review each exclusion and its reason separately. For example:

```json
{
  "source": [{"key":"a","kind":"automation","owner":"p1","visibility":"private","paused":false}],
  "target": [{"key":"a","kind":"automation","owner":"p1","visibility":"private","paused":true}],
  "exclusions": []
}
```

Use `kind: item` without `paused` for other assets. Exclusions are source keys that must not be on the target. The combined check requires a nonempty source. It checks metadata and paused state, not contents, next-run timestamps or completeness of the original inventory. Inspect those separately. For an in-place upgrade that must preserve active schedules, use `compare` and `behavior` separately instead of the paused migration gate.

```sh
python3 "$check" verify --chart "$chart" --sha256 "$archive_sha256" \
  --release "$release" --namespace "$namespace" --values "$values" --locks locks.json \
  --observed observed.yaml --personas expected.json observed.json --inventory inventory.json
```

Repeat `--values` in precedence order. Add `--upgrade` for upgrade semantics. This command re-renders the archive and checks the exact approved image set, manifests, access snapshots and inventory. A match does not prove that pods ran those images or that recovery works. Check image IDs, readiness, migration results, actual member actions and a tested restore before cutover. Keep all inputs private, including hook YAML which can contain literal credentials.

## Offline checks

Run `python3 -B -m unittest discover -s scripts/helm-handoff` and `bash packaging/helm/openwork-ee/tests/image-locks.sh`. The synthetic profiles in `profiles/` exercise external infrastructure references and are not turnkey production values. Tests use Helm's memory driver and local archives, not a live cluster.
