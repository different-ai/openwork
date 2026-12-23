# Remote session command settlement

At `41de1043ce`, a committed create command has at most one claimant and one completion write. An exact completion retry returns the same outcome without rewriting it; a different payload conflicts. The original runner can finish even if the row has already been marked expired. This is necessary when work started before expiration and the completion reached Den later.

`RemoteCommand.tla` models one existing, untargeted create command, two eligible runner IDs, at most four claim requests total (one in flight per runner), three completion attempts by the claimant, one deadline crossing, and three abstract completion payloads. Two delivered payloads differ in summary; the failed payload represents one fixed error. The model separates the claim request's clock sample from its transaction and the deadline crossing from the conditional expiry update. A claim requested before the deadline can therefore use its sampled time after the deadline if the row has not yet been marked expired. This is modeled store behavior, not a finding that the desktop executes expired work. The model does not promise eventual delivery. Auth, target/attach/detach policy, admission retries across commands, desktop execution and journal recovery, network and DB errors, and notifications are out of scope. A lost completion reply is represented by another exact completion attempt, not an explicit transport state.

From the repository root:

```sh
export PATH=/opt/homebrew/opt/node@24/bin:$PATH
pnpm dlx everystate@0.4.1 -json specs/formal/remote/RemoteCommand.tla
pnpm dlx everystate@0.4.1 -json -config specs/formal/remote/RemoteCommandBroken.cfg specs/formal/remote/RemoteCommand.tla
```

The default config checks `TypeOK`, `OneClaimant`, `SingleSettlement`, and `ExactRetryReply`: 4,041 distinct states, 17,935 generated, depth 13, exit 0. The mutation rejects exact completion retries and exits 12 on `ExactRetryReply`: a runner claims, completes successfully, then retries the identical completion and gets a conflict. This is a deliberately broken model, not a confirmed product defect.

## Code validation

The Den test uses the production command store and a local test MySQL database. It asserts that two concurrent claims have exactly one winner. Its separate sequential run logs states read from the committed row and the store return value for initial claim, competing claim, recovery, expiration, late completion, conflicting completion, and exact completion retry. It also checks the row's `updated_at` is unchanged by both completion retries. The test emits a trace only when requested. Set `DEN_API_TEST_MYSQL_URL` if your test server is not at the API harness's default URL.

```sh
export OPENWORK_REMOTE_COMMAND_TRACE="$PWD/specs/formal/remote/remote-command.jsonl"
pnpm --filter @openwork-ee/den-api exec node --conditions=development --import tsx --test test/api/remote-command-formal.api.test.ts
pnpm dlx everystate@0.4.1 conform -json -trace "$OPENWORK_REMOTE_COMMAND_TRACE" specs/formal/remote/RemoteCommand.tla
```

Both MySQL tests passed. `everystate conform` matched all 14 observations in `remote-command.jsonl` (exit 0, no hidden steps). Conformance covers this recorded run, not all MySQL concurrency or the full HTTP/desktop flow.
