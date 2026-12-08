# Durable engine for Personal Agent chats

- **Feature key:** `runnerDurableEngine`
- **Deployments:** cloud and self-hosted
- **Author:** `benjaminshafii`
- **Default:** off

## What changes

When both `personalAgents` and `runnerDurableEngine` are on for a member, the runner can use the durable engine for their Personal Agent standing chats. It summarizes older messages in long conversations to make room for more context without removing them from chat history. An in-progress turn can continue after a runner restart when the runner regains access to the model and tools. Chats that already have turns keep their original engine. Scheduled routines and other chats are unchanged.

## Try it locally

1. Start a local runner that supports the durable engine and point local Den at it. Start Den with `DEN_DEPLOYMENT=cloud`, where `personalAgents` is available.
2. In Den's `/admin`, turn on `personalAgents` and `runnerDurableEngine` for a local test organization. Open a new Personal Agent chat and send a message. The runner's session JSON should show `"engine": "pi-durable"`.
3. Turn off `runnerDurableEngine` and send another message in the same chat. Check that its history is still readable and that the reply arrives. Start a new chat and check that its runner session has no `engine` field.

## Rollout and rollback

Deploy a runner that supports the durable engine before turning on the Den flag. If the runner is older, it rejects the unknown field with `400 invalid_request`. A runner from the first release of the engine, which still had a setting for it, answers `400 engine_unavailable` while that setting is off. In both cases Den retries once without the preference and creates the chat on the default engine.

To stop new chats from using the durable engine, turn off `runnerDurableEngine` in `/admin`. Existing durable chats keep working on the same engine, including work in progress.

## What to watch

- Check feature usage in `/admin` to see how many members have sent turns on the durable engine during rollout.
- Watch for `400 invalid_request` or `400 engine_unavailable` on the first session setup request. If the retry succeeds with no `engine` in the response, the chat used the default engine. If this happens after rollout, check the runner version.
- Check turn failures and replies that do not continue after a restart. Compare affected sessions with their runner session JSON and turn status to see which engine was in use.
