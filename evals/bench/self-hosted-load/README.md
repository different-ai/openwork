# Self-hosted concurrency and SSE rehearsal

Use this standalone Node 24 tool to rehearse an opening-hour burst on an OpenWork staging or disposable self-hosted deployment. Measure how much work you actually sent, whether the API served it, and whether a stream kept delivering useful content **after** its headers arrived. The report is evidence for the next test, not a capacity guarantee.

**Never run against production customer deployments without explicit written maintenance approval.** This MVP is for non-production only. Run from a dedicated generator, use synthetic traffic and a deterministic fixture, and agree on an abort limit and test window with the deployment owner. `--confirm-non-production` is an operator acknowledgement, not an environment detector. Stop with Ctrl-C if the deployment or generator becomes unstable; an interrupted run does not produce a completed receipt. The harness installs nothing, does not deploy or change Den, follows no redirects, and makes only GET requests to explicitly selected origins. Only use workload routes approved as read-only. Use a scratch directory for receipts; they are written locally, never uploaded.

## Verify the harness first

From the repository root, in a scratch location with fresh output filenames:

```sh
node --test evals/bench/self-hosted-load/run-rehearsal.test.mjs
node evals/bench/self-hosted-load/run-rehearsal.mjs --self-test \
  --out-json ./mock-rehearsal.json --out-md ./mock-rehearsal.md
```

The self-test starts and cleans up a loopback mock; it uses no external destinations. The test suite also injects 413/503, early EOF, keepalive-only stalls both before and after useful content, an absolute deadline, and offered load the generator could not dispatch. A mock receipt verifies the harness, not OpenWork capacity.

## Rehearse 100 → 250 → 500 → 1,000

1. On your disposable reference deployment, choose the vantage (e.g. the staging ingress, not a direct pod path). Note the build, topology, test window, route mix, and acceptance limits for launch coverage, TTFC, idle gaps, and normal completions. Run each step with the same fixture timing and duration. Keep the test isolated from real users, data and providers.
2. Provide an **operator-managed synthetic SSE fixture**, reachable through the route or proxy you want to test. This PR does not install that fixture or supply a built-in Den streaming path. The built-in loopback fixture is for harness verification only. External mode uses unauthenticated GETs with HTTP/1.1, and does not run sign-in, authenticated chat, uploads, or provider calls. The fixture must respond with `2xx` and `Content-Type: text/event-stream`, without compression; send non-empty `data:` frames for useful content and end with a fully blank-line-delimited `event: done` frame with data, or `data: [DONE]`. Reserve other non-empty data for useful content and send wire keepalives as `: keepalive` comments. For overlap, emit several chunks over about 3–4 seconds, evenly spaced under the chosen idle threshold, then send the terminal marker. A fixture isolated behind the ingress measures that path, not Den or provider streaming internals.
3. Run `smoke` first (five synthetic actors). Then run `100`, `250`, `500`, and `1000` **one at a time**; stop and investigate if coverage or an agreed limit is missed. Replace both `.invalid` placeholders with your approved staging origins. Use unique output files each time (existing files are never overwritten).

```sh
profile=100
node evals/bench/self-hosted-load/run-rehearsal.mjs \
  --profile "$profile" --confirm-non-production \
  --target-api https://api.rehearsal.invalid --target-web https://web.rehearsal.invalid \
  --api-path /ready --sse-path /bench/stream \
  --duration-sec 60 --stall-threshold-ms 2000 --request-timeout-ms 10000 \
  --out-json "./rehearsal-$profile.json" --out-md "./rehearsal-$profile.md"
```

`--users` overrides the profile count (1–1,000); `--duration-sec` sets the admission window (1–900 s, default 30 s or 1 s in self-test). `--help` lists the flags. The process exits `0` for clean workload and baseline evidence (not an SLO verdict), `1` after writing receipts if there were drops, failures, timeouts, missing first semantic content, or a failed baseline, and `2` for invalid input or a harness/output error. Baseline evidence is separate and advisory: a failed baseline does not stop the workload automatically.

## Make the decision from the report

- **Check actual load before latency.** The generator runs API `/health`, API `/ready`, and Web `/api/health` once before the window. The first load wave starts all actor slots together, followed by one scheduled API GET per actor per second and one SSE start per actor every five seconds. Each actor can have one in-flight request per lane. Both lanes launch in small batches within each shared burst window to let socket callbacks advance. Launches at least 250 ms late, or with a prior request still occupying the slot, are counted as drops rather than queued or retried. `target_missed` means not all scheduled offers were dispatched. Slow target responses can occupy slots; do not assume every drop is generator CPU saturation. Compare actual peak in-flight actors, actor-minutes within the window, and open SSE peak with the agreed envelope. An actor is active only while a request is in flight, not while waiting between slots. These are synthetic actors, not signed-in users. Check generator CPU and file descriptor limits at upper steps and repeat from the same vantage.
- **Reconcile the ledger.** `offered = admitted + generatorDropped`. `admitted` means the client dispatched an attempt, not that the server admitted it; HTTP rejections such as 413 or 503 are visible in status counts. Transport error counts, such as local file descriptor exhaustion or a connection reset of unknown cause, are separate from HTTP statuses. The harness stops dispatching at the cutoff, shows outstanding work at cutoff, and waits for deadlines/terminal outcomes before totaling `admitted = completed + failed + timedOut`. Health checks are not counted as workload. Ratios use admitted attempts, and the normalized failure share includes absolute timeouts. The stall and missing-first-chunk shares use valid post-header SSE responses. No eligible observations means JSON `null` / `no_data`, not `0%`.
- **Don't confuse a 200 or a keepalive with progress.** `acceptToHeadersMs` is measured from local dispatch (including connection/TLS time), not from server-side acceptance. Header timing includes non-2xx responses. TTFC (headers → first semantic chunk) includes only streams with content: check the missing-first-chunk share beside it. `maxInterChunkGapMs` is the per-stream maximum between two semantic chunks; it has no sample if there were fewer than two. The post-header idle measure includes the leading and trailing waits, even if the next chunk never arrived. Quantiles use nearest rank with sample counts. An idle threshold crossing ends the attempt as `idle_stall`; comments, empty data, and partial frames do not reset it. A valid SSE response without its terminal marker is `premature_eof` if it ends first. If the overall request deadline arrives first, it is `timeout`; a non-success status, invalid SSE headers or pre-header transport failure is `http_error`. The terminal marker establishes protocol completion; a marker without useful content is still flagged by the missing-first-chunk share and yields exit `1`.
- **Share the next decision, not a sizing claim.** Review the files before sharing internally. They record aggregate counts and timings, never target addresses, headers, payloads, or user IDs. Add a sanitized setup description, highest step meeting all agreed limits, first failed or unproven step, and what to repeat. Do not declare a pass on a coverage miss. No bottleneck diagnosis, soak/failover qualification, production changes, or real-customer rollout claim is included.
