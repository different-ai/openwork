# Context meter

`contextMeter` · cloud and self-hosted · owner: PaulJacome · off by default

Turn this on to add a small ring next to **Send**. It shows how much of the context the chat is using with the chosen model. Hovering or clicking it shows the figures and a **Compact now** button.

![The context meter open, next to Send](context-meter.png)

OpenWork already compacts long chats by itself. The meter only makes it visible, so it is not a surprise.

- **100% is the point where the engine compacts**, not the model's full limit. It changes when the person picks another model.
- From 80% the ring turns amber and says how much is left.
- **Compact now** uses the chosen model, so it counts as one request to it.
- After compacting there is no figure until the next reply, because no engine reports one before that.
- With automatic compaction off, the meter measures against the full limit and says so.

The limits follow the rules of the two engines, copied in `apps/app/src/react-app/domains/session/sync/context-use.ts`. After an engine upgrade, compare them with `compactionTrigger` from `GET /api/experimental/session/:id/context/usage`.

**Turning it off.** The ring disappears. Automatic compaction and saved chats do not change.

To try it, turn it on, open a chat with a few replies and check the ring. Press **Compact now** and send another message: the figure should drop. Watch for a ring that reaches 100% long before the chat compacts, or after.

`apps/app/tests/context-use.test.ts` covers the figures and `apps/app/tests/opencode-v2-compaction.test.ts` covers compacting on the new engine.
