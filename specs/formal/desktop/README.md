# Desktop session sync: retired stream errors

`NoOrphanedConnection`: each unfinished, non-aborted subscription must remain reachable by the workspace stream watchdog and `dispose`.

Compared with `origin/dev` baseline `41de1043ce` in [`sync-stream-lifecycle.ts`](../../../apps/app/src/react-app/domains/session/sync/sync-stream-lifecycle.ts) and its caller [`startSync` in `session-sync.ts`](../../../apps/app/src/react-app/domains/session/sync/session-sync.ts). The watchdog aborts the old controller and schedules a retry without awaiting transport cleanup. When `connect()` starts the replacement, it assigns a new controller before awaiting `subscribe`. If the old `subscribe` or iterator rejects after that, the old `catch` checks only the lifecycle-wide abort signal. Its `scheduleRetry` clears the replacement's controller without aborting it. The old attempt's `finally` already checks ownership, but cannot restore the pointer. This can make the workspace report reconnecting while a replacement is active, start another subscription, and leave the orphaned stream out of disposal. `AbortController.abort()` signals cancellation; it does not join those pending operations.

The fix applies the existing controller-identity fence from the normal end and `finally` paths to the `catch` path. The guard ships behind `workspaceSyncRetiredErrorFence`, off by default on cloud and self-hosted deployments. The positive model holds the flag on; the negative model holds it off, matching the source baseline. The regression runs the shipped lifecycle with fake timers and a controlled subscription Promise. Before the fix, the old rejection moved the phase from `live` to `reconnecting`; after the fix the replacement stays live, no extra retry starts, and disposal aborts it. The test does not measure how often the native transport settles in that order.

## Run from the repository root

```sh
export PATH=/opt/homebrew/opt/node@24/bin:$PATH
pnpm dlx everystate@0.4.1 -json specs/formal/desktop/SyncStreamLifecycle.tla
pnpm dlx everystate@0.4.1 -json -config specs/formal/desktop/SyncStreamLifecycleUnfenced.cfg specs/formal/desktop/SyncStreamLifecycle.tla
pnpm --filter @openwork/app exec bun test tests/sync-stream-lifecycle.test.ts
```

- Fixed configuration: `TypeOK` and `NoOrphanedConnection` pass, with 1,795 generated states, 484 distinct states, and depth 11.
- Negative control (pre-fix catch): `NoOrphanedConnection` fails with exit 12, after 30 generated states and 22 distinct states. Shortest trace: start attempt 1, watchdog aborts it, retry starts attempt 2, attempt 1 rejects. Then controller is `0` while attempt 2 is still pending and not aborted.
- One lifecycle, at most three attempts, one retry timer. The model allows subscription success or failure, iterator completion or failure, watchdog aborts, generation notifications, and disposal. It models elapsed time as nondeterministic watchdog and retry opportunities, and abstracts error classification and generation comparison into the possible retry reasons. It assumes synchronous callbacks do not reenter the lifecycle. No fairness or recovery time is proved. Event delivery, diagnostics, transport internals, cross-workspace interactions, and phase accuracy on late fulfillment are outside the checked invariant. Deadlock checking is disabled because teardown or exhausting the attempt bound legitimately stops the model.
