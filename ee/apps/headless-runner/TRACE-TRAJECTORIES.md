# Reading a trajectory

An episode groups a root message with the task and report turns it spawned in the same session. The episode ID is `sessionId/rootMessageId`. Each turn lists numbered steps and their attempts. A retry is a new attempt, not another completed step. An attempt can have an observation, a model answer descriptor, tool result descriptors and an outcome. A task's terminal status and the delivery of its report are separate facts.

Version 1 records counts, sizes, timing and the model named in the answer. It does not embed observations, prompts, answers, arguments or tool output. A restricted `session_transcript` reference identifies the session, message, step and optional call. Reading the actual content requires separate authorization; a reference is not a credential. Provenance identifies the builder, trace version, event range, truncation and anomalies.

By default `feedback` is empty and `reward` is null. Supply feedback separately, with a source, source version, kind, value, timestamp and target episode ID (`appliesTo`). Only an explicit numeric `reward` entry for that episode sets its reward; the newest wins. A completed turn or successful delivery is an outcome, not a reward. Assistant notes and UI labels are not ground truth.

## Inspecting and replaying

Run `tsx scripts/trace-inspect.ts test-fixtures/trace/stalled-model-request.jsonl` to inspect an invented stall. A model request can have received headers without finishing. Tool dispatches show activity; successful recorded results, committed steps and measured scratch files are reported separately. Unknown file counts are not zero.

The inspector also accepts stdin (`-`), `--json`, `--trajectory` and a fixed `--now` in milliseconds. By default the clock stops at the last ingestion. Invalid nonblank lines are skipped and counted; in JSON mode a count accompanies the result when lines were skipped.

Offline replay orders the recorded events by session and sequence, checks their links and reconstructs the summary. It counts distinct observed step starts, not retries. A tool stub returns only unambiguous recorded references and refuses missing results. Replay never invokes a model or tool, resolves a transcript reference, writes files or contacts a service.

A crash, pruning or a cap can leave events missing. An unanswered boundary locates the first missing observation, not a proven cause. Without content a policy cannot be re-run from telemetry alone. Nothing here trains a model or exports data to another system.
