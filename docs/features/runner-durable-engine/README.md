# Durable engine for Personal Agent chats

- **Feature key:** `runnerDurableEngine`
- **Deployments:** cloud and self-hosted
- **Author:** `benjaminshafii`
- **Default:** off

## What changes

When both `personalAgents` and `runnerDurableEngine` are on for a member, the runner can use the durable engine for their Personal Agent standing chats. It summarizes older messages in long conversations to make room for more context without removing them from chat history. An in-progress turn can continue after a runner restart when the runner regains access to the model and tools. Chats that already have turns keep their original engine. Scheduled routines and other chats are unchanged.

## Try it locally

1. Start a local runner that supports the durable engine with `HEADLESS_PI_ENGINE=on`, and point local Den at it. Start Den with `DEN_DEPLOYMENT=cloud`, where `personalAgents` is available.
2. In Den's `/admin`, turn on `personalAgents` and `runnerDurableEngine` for a local test organization. Open a new Personal Agent chat and send a message. The runner's session JSON should show `"engine": "pi-durable"`.
3. Turn off `runnerDurableEngine` and send another message in the same chat. Check that its history is still readable and that the reply arrives. Start a new chat and check that its runner session has no `engine` field.

## Rollout and rollback

Deploy the runner with `HEADLESS_PI_ENGINE` enabled before turning on the Den flag. If the runner is older or its setting is off, Den retries without the engine preference and new chats use the default engine.

To stop new chats from using the durable engine, turn off `runnerDurableEngine` in `/admin`. Existing durable chats keep their engine and history, including work in progress. Keep `HEADLESS_PI_ENGINE` on as long as those chats exist; otherwise they can still be read, but new turns fail with `503 engine_unavailable`.

## What to watch

- Check feature usage in `/admin` to see how many members have sent turns on the durable engine during rollout.
- Watch for `400 engine_unavailable` or `400 invalid_request` on the first session setup request. If chat setup succeeds on the retry with no `engine` in the response, it used the default engine. If this happens after rollout, check the runner version and its setting.
- Watch for `503 engine_unavailable` on existing durable sessions. Check that the runner still has the engine enabled before retrying the turn.
- Check turn failures and replies that do not continue after a restart. Compare affected sessions with their runner session JSON and turn status to see which engine was in use.
