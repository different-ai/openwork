# Durable engine for Personal Agent chats

- **Feature key:** `runnerDurableEngine`
- **OpenWork Cloud:** generally available wherever `personalAgents` is enabled; no separate rollout control
- **Self-hosted:** unchanged; `runnerDurableEngine` remains configurable and defaults to off. `personalAgents` remains Cloud-only.
- **Author:** `benjaminshafii`

## What changes

Den prefers the durable engine for new Personal Agent standing chats on Cloud. It summarizes older messages in long conversations to make room for more context without removing them from chat history. An in-progress turn can continue after a runner restart when the runner regains access to the model and tools. Once a chat has turns, the runner keeps it on its original engine. Scheduled routines and other chats are unchanged.

## Try it locally

1. Start a local runner that supports the durable engine and point local Den at it. Start Den with `DEN_DEPLOYMENT=cloud`.
2. In Den's `/admin`, turn on `personalAgents` for a local test organization. Start a new Personal Agent standing chat and send a message. The runner's session JSON should show `"engine": "pi-durable"` without configuring `runnerDurableEngine`.
3. If you have a standing chat with turns from before the upgrade, send another message. Check that its history is still readable, a reply arrives, and the runner still reports the original engine (no `engine` field for the default engine).

## Runner compatibility

A runner that predates engine selection rejects the field with `400 invalid_request`. A runner from the first release of the engine can answer `400 engine_unavailable` while its own setting is off. In both cases Den retries once without the preference. A new session created by that retry uses the default engine. Existing sessions with turns keep their stored engine.

## What to watch

- Watch for `400 invalid_request` or `400 engine_unavailable` on the first session setup request. If the retry succeeds with no `engine` in the response, the chat used the default engine. Check the runner version if this is unexpected.
- Check turn failures and replies that do not continue after a restart. Compare affected sessions with their runner session JSON and turn status to see which engine was in use.
