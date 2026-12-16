# Lifecycle trace

The runner can keep an append-only journal of every boundary a turn crosses: admitted, started, each step attempt,
each model HTTP attempt, each tool call, each commit, cleanup, the turn's ending, and whether a background task's
report was delivered. It answers the question the turn log line cannot: **what was the last thing that finished, and
what was started and never answered?**

It is off by default. `HEADLESS_TRACE=on` turns it on for a runner; `off` is the kill switch. With it off the runner
writes no events, observes no model requests, and the read route answers `404 trace_not_enabled`.

In production it is a plain variable of the `celld-production` environment, `HEADLESS_TRACE`, which the deploy workflow
merges over `CELLD_RUNNER_VARS`. Change it, then run the workflow: a settings change is a new bundle, so cells switch
to it. The deploy log says `lifecycle trace: enabled` or `disabled`.

| Setting | Default | Meaning |
|---|---|---|
| `HEADLESS_TRACE` | `off` | `on` journals turns handled by this runner |
| `HEADLESS_TRACE_RETENTION_DAYS` | `30` | Events older than this are deleted (1 to 90) |
| `HEADLESS_RUNNER_VERSION` | unset | When set, written on each step attempt so a trace names the build that produced it |

## What an event is

One row per boundary, in the conversation's own database (`trace_events`, migration 9). The schema is
`src/trace/events.ts`, version 1.

| Field | Meaning |
|---|---|
| `seq` | Position in the session's journal: the order events were written |
| `sessionId`, `messageId`, `kind`, `parentMessageId` | The turn, and for a task or report, the turn it came from |
| `step`, `attempt`, `modelAttempt`, `callId` | Model step (from 0), attempt at that step (from 1), HTTP attempt (from 1), tool call |
| `causeSeq` | The event this one answers: the dispatch a return belongs to, the attempt a commit closes |
| `type`, `outcome` | The boundary, and `ok`, `error`, `cancelled`, `timeout` or `abandoned`; `null` for an event that only starts something |
| `at`, `ingestedAt` | When it happened and when it was written. They differ for anything observed after the fact |
| `durationMs`, `data`, `error` | Elapsed time, allowlisted counts and codes, and a safe description of what was thrown |

An outcome is only ever written by the code path that reached it. Nothing is recorded from a `finally` block as
success: a call that never returns leaves a `tool.dispatched` with no `tool.returned`, which is the evidence.

### Boundaries

| Events | Written when |
|---|---|
| `turn.admitted`, `turn.started`, `turn.ended` | The turn's status changes, **in the transaction that changes it**. The event exists exactly when the status does, in either execution mode |
| `turn.end_unrecorded` | The runner gave a turn up and the write of its ending failed. The stored status is unchanged |
| `step.attempt_started` | A step attempt begins (step mode) |
| `step.attempt_abandoned` | A later attempt finds an earlier one that never closed: a runner died or lost the turn mid-step |
| `model.request_started`, `model.response_opened`, `model.request_ended` | An HTTP attempt is sent, its headers arrive, its body ends. A stream that is cut or hangs has the first two and no third |
| `model.answer_received`, `step.answer_saved` | The answer is parsed, then saved before any tool runs |
| `tool.dispatched`, `tool.returned`, `tool.threw`, `tool.result_recorded` | A call starts, returns (with what its code threw, if the runner turned that into an error result), or throws; then its result is saved |
| `tool.recovered`, `tool.unanswered` | A re-run step picks a finished result up, or writes "interrupted" for a call it will not repeat |
| `transcript.prepared`, `step.committed`, `step.failed` | Messages are serialized (large outputs offloaded), the step commits, or it fails with the phase it was in |
| `cleanup.started`, `cleanup.ended` | The tool session is closed after a step |
| `delivery.report_admitted`, `delivery.report_skipped`, `delivery.report_ended` | On the task: its report turn was queued, was not, or ended. A task is delivered only when the last one is `ok` |
| `progress.none` | A held step has crossed no boundary for 10 minutes (then 20, 40, up to six times). It names the phase. It is written by a timer and whenever the host asks for the next due step, and changes nothing about the turn |
| `trace.truncated` | The turn reached its event cap |

Step, model, tool and cleanup events are written for step-mode turns (`execution: "steps"`). A turn run in one go has
its `turn.*` and `delivery.*` events only.

## Activity is not progress

`summarizeTrace` (`src/trace/summary.ts`) reads a list of events and reports four things separately for each turn:

- **Raw activity**: tool calls dispatched. A count, not a result.
- **Verified progress**: steps committed and tool results that returned without error and were saved.
- **Durable outputs**: scratch files the turn has written, as a count and size, from the newest commit.
- **Delivery**: for a task, whether its report turn ended `ok`. Admitted is not delivered.

It also gives the last boundary that closed successfully, the first one still open, and a classification for tasks
(`live`, `stalled`, `failed`, `finished_undelivered`, `delivered`, `cancelled`, `abandoned`, `queued`).

## What is never stored

Events hold identifiers, counts, sizes, durations and fixed codes. `traceData` keeps only allowlisted keys with
allowlisted shapes and drops everything else. There are no prompts, model text, tool arguments, tool output, file
names, URLs, emails or credentials, and no hashes of any of them.

`describeThrowable` keeps what is safe of anything thrown, an `Error` or not: its name, a `code`, the message only
when it reads as a code (any other message is counted, not stored), and up to 12 stack frames as `function
file.js:line` without directories. A turn with scoped model access keeps the shape of the error and nothing else.

## Who can read it, and for how long

- Events live in the session's database, so they share its owner checks and its cell.
- `GET /v1/sessions/:id/trace?messageId=&after=&limit=&view=events|summary` needs the service token. A session with
  an owner is returned only to a caller that passes that owner as `expectedOwner`; anything else is `404
  unknown_session`. The route reads one session and never lists others.
- Deleting a conversation deletes its events. Removing a message removes that turn's events and those of its tasks
  and reports. Sealing old turns into a segment keeps their events until retention.
- Events older than `HEADLESS_TRACE_RETENTION_DAYS` are deleted the next time the journal is written to; no job wakes
  an idle cell for it.
- A turn keeps at most 1,000 events and a session 5,000. Past a turn's cap, one `trace.truncated` is written and only
  endings and delivery are still recorded.
- A conversation export does not include its trace.

## Tracing never changes a turn

`TraceJournal.append` returns `null` instead of throwing. A write that fails is counted, reported at most once every
ten minutes as `trace_write_failed`, and the turn carries on with the same transcript, usage and files it would have
had (`scripts/trace-runner.test.ts` proves this against a database that refuses every trace write).

## Reading a trace offline

```bash
pnpm exec tsx scripts/trace-inspect.ts trace.jsonl            # plain summary
pnpm exec tsx scripts/trace-inspect.ts trace.jsonl --json     # the summary as JSON
pnpm exec tsx scripts/trace-inspect.ts - --trajectory < trace.jsonl
```

The input is one event per line. The command reads a local file or stdin, writes to stdout, and makes no request.
`test-fixtures/trace/` holds synthetic traces for each failure shape, with the summary and trajectory each must give;
`pnpm test:trace` checks them.

Trajectories for evaluation, and what offline replay does and does not do, are in
[TRACE-TRAJECTORIES.md](./TRACE-TRAJECTORIES.md).

## Not covered yet

- The cell host's own lifecycle (an isolate being retired, an alarm being refused) is not in the journal; the runner
  cannot see it. `step.attempt_abandoned` and `progress.none` are how its effects show up.
- Nothing is sent to Den. A trace is read from the runner that holds the conversation.
- The conversation's answer to "how is it going?" still reads the task list, not the trace.
