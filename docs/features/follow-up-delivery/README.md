# Follow-up delivery status

## What people get

A message sent while the agent is working may wait for the current step to
finish. While it waits, "Waiting for the current step to finish" shows under
the sent message. A message the agent reads within 600 ms never shows the
label. The label clears when the agent reads the message, the message is
cancelled, or the conversation goes idle.

Only OpenCode v2 chats report delivery.

## How it works

The engine keeps undelivered messages in a per-conversation inbox and reports
`session.inbox.enqueued`, `session.inbox.delivered` and
`session.inbox.cancelled`. The engine adapter turns these into a waiting event
and a settled event; session sync keeps the waiting message ids per
conversation in memory (`follow-up-delivery-store.ts`). Nothing is stored or
sent anywhere.

A label that never clears can indicate a missed `session.inbox.delivered`
event while the conversation stays busy.
