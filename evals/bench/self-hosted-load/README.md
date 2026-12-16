# Self-hosted concurrency and SSE rehearsal

To rehearse an opening-hour burst on a disposable OpenWork deployment, **first put an operator-managed synthetic SSE fixture behind the staging ingress you want to test**. It should send useful `data:` frames over a few seconds and an explicit terminal frame. Den has no built-in synthetic streaming route for this tool. The standalone Node 24 harness measures delivery, API results and post-header progress along that test path; it does not measure production capacity.

**Never run against production customer deployments without explicit written maintenance approval.** This tool is for non-production only. Use a dedicated generator, synthetic data and a deterministic fixture. Agree on stop limits and a test window with the deployment owner. Repeat the exact hostname of every target as an acknowledgement (`--confirm-non-production-host`, no scheme or port); the tool cannot verify that a host is staging. Stop with Ctrl-C if the target or generator is unstable. The tool only sends GETs to explicit origins, follows no redirects, does not modify Den, and does not upload receipts.

## Verify the harness first

From the repository root, with fresh output filenames:

```sh
node --test evals/bench/self-hosted-load/run-rehearsal.test.mjs
node evals/bench/self-hosted-load/run-rehearsal.mjs --self-test --profile 1000 \
  --out-json ./mock-rehearsal.json --out-md ./mock-rehearsal.md
```

The built-in fixture only listens on loopback. It checks that the generator can schedule the offers, not that Den can handle them. Use a fresh filename for both reports. The CLI reserves both files before the first probe and never overwrites an existing receipt. An interrupted run can leave empty or incomplete files; do not treat those as receipts.

## Rehearse 100 → 250 → 500 → 1,000

1. **Pick the path and limits.** Record the test window, build, topology, vantage, expected concurrency, and acceptance limits (completion, time to first content, gaps and timeouts). Agree on an explicit, lightweight, read-only API route. **Do not use `/ready` for load**: it runs `SELECT 1`, drives the Kubernetes readiness probe, and like `/health` is excluded from Den request telemetry. The tool reserves API `/health`, API `/ready`, and Web `/api/health` for one probe each before and after the workload.
2. **Configure the fixture.** Serve an unauthenticated read-only GET over HTTP/1.1, return 2xx with uncompressed `Content-Type: text/event-stream`, and send multiple non-empty `data:` frames over roughly 3–4 seconds, spaced closer together than the idle threshold. Keepalives must be SSE comments such as `: keepalive`. Finish with a blank-line-delimited `event: done` frame with non-empty data, or `data: [DONE]` followed by a blank line. A fixture behind the ingress exercises that route, not Den/model internals. No authenticated chat, uploads, real users or providers are involved.
3. **Step up one run at a time.** Start at `smoke` (5), then use `100`, `250`, `500`, and `1000` with the same fixture, vantage and run duration. Replace the placeholders with approved staging values. If API and Web use different hostnames, repeat `--confirm-non-production-host` once for each distinct hostname. Stop on a hold decision.

```sh
profile=smoke
node evals/bench/self-hosted-load/run-rehearsal.mjs \
  --profile "$profile" --confirm-non-production-host '<YOUR_STAGING_HOST>' \
  --target-api 'https://<YOUR_STAGING_HOST>' --target-web 'https://<YOUR_STAGING_HOST>' \
  --api-path '/<YOUR_READ_ONLY_API_PATH>' --sse-path '/<YOUR_SYNTHETIC_SSE_PATH>' \
  --duration-sec 60 --stall-threshold-ms 2000 --request-timeout-ms 10000 \
  --out-json "./rehearsal-$profile.json" --out-md "./rehearsal-$profile.md"
```

`--users` overrides the profile (1–1,000); `--duration-sec` controls the admission window (1–900 s; defaults to 30 s, or 1 s for self-test). Exit `0` means review the evidence against agreed limits, **not** that the deployment passed; `1` means hold, with receipts; `2` means an input, setup or output error. A failed before-load probe is reported but does not automatically abort the configured workload.

## FDE pass / hold decision checklist

1. **Did we deliver the planned workload with a healthy generator?** Hold for any generator drops, missed peak or actor-minutes target, or `generator_unhealthy`. Do not blame the target based on suspect timing. Repeat from a dedicated generator and check CPU and file descriptor limits.
2. **Did health and readiness stay available?** Hold if any before/after probe failed. Passing probes alone do not clear the next two checks.
3. **Did admitted work finish normally?** Hold if either lane misses the agreed completion rate, or if post-header stalls, missing first chunks or timeouts exceed the agreed limits. A `no_data` row with an expected cohort is unproven. Example *starting limits for a deterministic lab fixture*, not product SLOs: all offers dispatched, all attempts complete normally, no stalls or missing first chunks.
4. **Was it fast enough?** Compare the headers-to-first-semantic-chunk p95 and gaps against the limits chosen for the fixture (e.g. TTFC p95 ≤500 ms if the fixture is configured to send first useful content promptly). Look at sample counts and fractions together. Advance only if all four checks meet the agreed limits; otherwise report the first failed or unproven step and what you will retest.

### Read the receipts

- The first wave dispatches both lanes in batches inside a 750 ms launch window; each actor has one API offer per second and one SSE offer every five seconds. A slot that is already busy, expired or past cutoff is dropped, not queued or replayed. Peak active actors and active actor-minutes measure dispatched work in flight, not signed-in people; even a zero-drop run can have less overlap than planned. Offered = admitted + generator dropped. Admitted means local dispatch, not server acceptance. After draining, admitted = completed + failed + timed out.
- JSON `gsm` (Goals → Signals → Metrics) gives normalized outcome ratios with numerators and denominators. Completion and failure use all admitted attempts; the failure ratio includes timeouts. Post-header stall and missing-first shares use valid SSE responses. Empty denominator means `null`/`no_data`, never a green 0%. Early EOF without a framed terminal marker is not normal. A terminal marker without useful content is flagged separately even if it closed normally.
- `acceptToHeadersMs` means local dispatch to **2xx** headers (including connect/TLS); `non2xxAcceptToHeadersMs` reports rejections separately in each lane. Headers alone are not stream success. TTFC includes only streams that produced useful content. The inter-chunk metric needs at least two semantic chunks; the post-header idle metric also measures the leading and trailing waits. Comments, empty data and incomplete frames cannot reset a semantic stall. Percentiles use nearest rank: for small cohorts the high percentiles may just be the maximum.
- Event-loop lag is sampled on the generator through workload and drain (10 ms resolution, minus the sampling interval). Missing lag evidence, or p99 **or max** over 50 ms, sets `generator_unhealthy` even if all offers were dispatched. Outcome counts are observed client outcomes; timing and stall attribution are inconclusive in that case.

### Example Markdown report (illustrative loopback fault run)

```markdown
# Self-hosted load rehearsal

- Evidence: **loopback_mock**; admission window 2026-01-01T09:00:00.000Z → 2026-01-01T09:00:01.000Z UTC; drained by 2026-01-01T09:00:01.000Z UTC.
- Verdict: **workload_or_probe_failed**. Apply the agreed acceptance limits before increasing load.
- Profile **custom**: 2 synthetic actors, 1s; API every 1000 ms, SSE every 5000 ms per actor; synchronized first wave.
- Launch coverage: **all_offers_dispatched**. Peak active actors: 2; active actor-minutes: 0.0041; peak open SSE: 2; work still in flight at cutoff: 0 (included in totals after drain).
- Generator event-loop lag: p95 0.42 ms; p99 0.65 ms; max 0.80 ms (99 samples, 50 ms budget).
- Semantic idle threshold: 120 ms; absolute attempt deadline: 10000 ms.

## Health and readiness (before and after load)

| When | Check | HTTP status | Outcome |
| --- | --- | --- | --- |
| before | apiHealth | 200 | normal |
| before | apiReady | 200 | normal |
| before | webHealth | 200 | normal |
| after | apiHealth | 200 | normal |
| after | apiReady | 200 | normal |
| after | webHealth | 200 | normal |

## Work accounting

| Lane | Offered | Admitted¹ | Completed | Failed | Timed out | Generator dropped |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| API | 2 | 2 | 2 | 0 | 0 | 0 |
| SSE | 2 | 2 | 0 | 2 | 0 | 0 |

¹ Admitted means dispatched by the generator, not accepted by the server. Failed excludes timed out in this table; the normalized failure rate below includes both.

| Lane | Completed normally / admitted | Failed incl. timeouts / admitted |
| --- | ---: | ---: |
| API | 100.00% (2/2) | 0.00% (0/2) |
| SSE | 0.00% (0/2) | 100.00% (2/2) |

## What happened after SSE headers?

- Stalled after headers: **100.00% (2/2)** valid SSE responses. Comments and empty data do not reset the clock.
- No first semantic chunk: **100.00% (2/2)** valid SSE responses.
- Terminal outcomes: normal: 0; premature_eof: 0; idle_stall: 2; timeout: 0; http_error: 0.
- HTTP statuses: API 200: 2; SSE 200: 2.
- Transport errors: API none observed; SSE none observed.

| Timing (ms) | Samples | p50 | p95 | p99 | Max |
| --- | ---: | ---: | ---: | ---: | ---: |
| Dispatch → API 2xx headers | 2 | 1.12 | 1.25 | 1.25 | 1.25 |
| Dispatch → API non-2xx headers | 0 | — | — | — | — |
| Dispatch → SSE 2xx headers | 2 | 1.3 | 1.4 | 1.4 | 1.4 |
| Dispatch → SSE non-2xx headers | 0 | — | — | — | — |
| Headers → first semantic chunk | 0 | — | — | — | — |
| Per-stream max gap between semantic chunks | 0 | — | — | — | — |
| Per-stream max observed post-header idle | 2 | 120.1 | 120.2 | 120.2 | 120.2 |

Compare with the agreed workload and acceptance limits before increasing load. A health 200, a quick header, or an all-dispatched run is not a capacity pass. If launch coverage was missed, hold and repeat with adequate generator capacity or investigate blocked slots first. Mock results only validate the harness.
```

**Decision in the example: hold.** All offers were dispatched and all probes passed, but neither stream produced useful content. The absent TTFC sample is not evidence of a fast first chunk. Share the Markdown and JSON internally only after reviewing them and adding a sanitized setup description. The receipts omit target addresses, paths, raw headers and payloads.

## Optional k6 2.0 companion

Use `scenario.k6.js` for a paced synchronized burst plus open API arrivals (~one GET per actor per second) and streaming HTTP arrivals (~one per actor per five seconds). These are separate k6 scenarios, not the Node actor-slot ledger. Inspect k6's dropped iterations and HTTP results. The stock k6 HTTP client does **not** measure semantic SSE chunks, terminal events or post-header stalls; the companion does not perform baseline probes or replace the Node report.

```sh
TARGET_API='https://<YOUR_STAGING_HOST>' CONFIRM_NON_PRODUCTION_HOST='<YOUR_STAGING_HOST>' \
  API_PATH='/<YOUR_READ_ONLY_API_PATH>' SSE_PATH='/<YOUR_SYNTHETIC_SSE_PATH>' \
  PROFILE=smoke DURATION_SEC=30 k6 run --no-usage-report evals/bench/self-hosted-load/scenario.k6.js
```
