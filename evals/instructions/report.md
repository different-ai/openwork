# Core product instruction audit: first enforcement slice

## Scope and inventory

Baseline: `8f914eee648189da6a536d930417ef1e9bb8f4b2`.
The tracked text census contains 708 files and 5,400,480 bytes: five scoped
instruction files, 23 skill/rule/agent/command files, 14 architecture/spec files,
and 666 other documentation files. Categories are filename heuristics, not a
claim that every file is injected into an agent. Published docs, legal text,
examples and historical notes are included to avoid silently missing text.
They are not automatically candidates for deletion.

Generate current paths, byte sizes, hashes and verbatim prose blocks with:

```sh
node scripts/instructions/inventory.mjs > /tmp/instruction-inventory.json
```

This is an inventory, not a completed semantic audit. Blocks are explicitly
unreviewed, not auto-classified by keywords. `root-claims.json` records the first
19 manually reviewed root claims, with classification, evidence and decisions.
Claims elsewhere remain unreviewed. Prose-block boundaries are not guaranteed
to be atomic claims; split compound blocks during review.

## Enforcement before pruning

`check-repository-policy.mjs` rejects tracked generated API contracts, nested
competing lockfiles and an unpinned/non-pnpm root package manager. Regression
tests create an isolated Git repository, generate an ignored SDK file and then
force-add it. Ignored local output is accepted; force-added output is rejected.

These tests run through `scripts/check.test.mjs`, which the existing required
Quick check workflow already executes. `pnpm check` invokes the same entry.
No workflow file changes are required. The guard covers tracked files, not
every transient local command or edit. It does not claim to recognize private
identities, feature rollout risk, suitable components or migration intent.

The corresponding generated-contract publication and package-manager prose
is removed from the root. Migration judgment stays. No skills, architecture
reference or other judgment text has been deleted based on unmeasured scores.

## Registered ablation, not a result

`protocol.json` defines two real core-product tasks, 18 trials, a 10-point rubric,
leak checks and a larger-set retention threshold of at least two points. Resolve
its instruction paths at the pinned baseline commit, not the current checkout. It
requires identical executable trees, fresh isolated state and independent
blinded grading. No trials have run. Worker/judge configuration and hidden
probes must be frozen before execution. Benchmark skill access is pending.

| Condition | Valid trials | Median | Opened/injected text audit |
| --- | --- | --- | --- |
| Full current text | 0 | not measured | not measured |
| Domain-only text | 0 | not measured | not measured |
| Minimal root | 0 | not measured | not measured |

Never-opened docs: unknown. Where text hurt or helped: unknown. A document
being inventoried by this audit is not evidence that an experimental worker
opened it. This maintainer's conversation is not a fresh blinded replicate.
No ablation-based pruning is justified yet.

## Verification

`node --test scripts/check.test.mjs`: 16 tests pass, including policy, inventory
and protocol regressions. The first policy test run failed with
`ERR_MODULE_NOT_FOUND` before implementation; after implementation it passes.
That initial failure proves a missing guard, not an existing runtime bug.
`node scripts/check-repository-policy.mjs`: zero current policy violations.
`git diff --check` and the changed-prose audit pass.

Full `pnpm check` failed: Den API typecheck exhausted the default Node heap
(`FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed -
JavaScript heap out of memory`), and product analytics could not launch
(`ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL`, `Command "tsx" not found`). The other
executed check groups passed. Helm, local MySQL and evals dependencies were
absent, so features, API contract and spec lint were explicitly skipped.
This is not a green full-suite verdict.
