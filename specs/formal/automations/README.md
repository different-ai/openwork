# Automation occurrence lifecycle

For a regular scheduled Automation, admitting an occurrence must not overlap an existing active occurrence, and once a run has a terminal status, cancellation must not replace it.

From this directory:

```sh
export PATH=/opt/homebrew/opt/node@24/bin:$PATH
pnpm dlx everystate@0.4.1 -json Automations.tla
pnpm dlx everystate@0.4.1 -json -config AutomationsLegacy.cfg Automations.tla
```

| Configuration | Result | Generated | Distinct | Depth |
| --- | --- | ---: | ---: | ---: |
| Atomic cancellation | `TypeOK`, `TerminalIsFinal`, `NoOverlappingRuns` pass (exit 0) | 15,601 | 4,680 | 17 |
| Legacy snapshot mutation | `TerminalIsFinal` fails (exit 12) | 74 | 62 | 5 |

Shortest failing trace: `claim` queues the run; `requestCancellationRead` reads `queued`; `expireUnclaimedDesktop` records `skipped`; the old `requestCancellation` writes `cancelled` from its stale read. When desktop dispatch or completion wins instead, the same old write can replace a running or successful status. The guarded update enabled by `automationAtomicCancellation` bases its decision on the database row at the write.

**Bounds and mapping.** One ordinary desktop Automation, two distinct due occurrence keys, at most two attempts per occurrence, and one in-flight cancellation read per run. The action comments map to `ee/apps/den-api/src/automations/{service,repository}.ts` at base `41de1043ce`. Claim duplicates and rejected writes are stutters: the key check is under the Automation row lock and backed by the DB unique index. The model includes abstract deadline/lease expiry and recovery, not exact clock arithmetic, delayed notifications, tokens, persistence failures, calendar or schedule edits, personal-agent queues, or cloud-specific policies. The successful lease writes are modeled as guarded transitions; this does not verify lease expiry or attempt fencing against production time. Cancellation is best-effort for running work; there is no liveness or claim that external work is undone.

**Real code.** `ee/apps/den-api/test/api/automation-cancellation.api.test.ts` boots Den with a disposable MySQL database. It interposes ordinary expiry, dispatch and completion immediately before the actual cancellation update. It also exercises queued cancellation and repeated occurrence claims. The expiry case records a JSONL projection of observed run status and attempt when `AUTOMATION_TRACE` is set. Set `DEN_API_TEST_MYSQL_URL` to a disposable local MySQL server and run from the repo root:

```sh
AUTOMATION_TRACE="$PWD/specs/formal/automations/run.jsonl" \
  pnpm --filter @openwork-ee/den-api exec node --conditions=development --import tsx \
  --test test/api/automation-cancellation.api.test.ts
cd specs/formal/automations
pnpm dlx everystate@0.4.1 conform -trace run.jsonl Automations.tla
```

For the red run, use the same API test with `AUTOMATION_TEST_LEGACY=1` and write `run-legacy.jsonl` instead. Its recorded expiry race matches the legacy model through observation 5, where it violates `TerminalIsFinal`; the fixed model rejects the old response.

**Not changed:** lease recovery can requeue a running row after a cancellation request; the cancellation marker persists but this model does not require that it suppress a later executor start. Changing retry policy would affect more than the confirmed terminal-state bug, and needs separate runner validation.
