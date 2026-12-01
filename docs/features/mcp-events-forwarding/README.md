# Forward MCP Events from connected servers

Cloud and self-hosted, with no flag of its own: it ships with [`mcpThreads`](../mcp-threads/README.md), which is generally available. Owner: `reachjalil`.

OpenWork Connect forwards the tools of the organization's connected MCP servers. It also forwards their events. An MCP client connected only to OpenWork can list a connected server's events, poll them, or subscribe to them by webhook, using the member's own sign-in to that server. This builds on [session and computer MCP events](../native-mcp-events/README.md) and reuses the receiver from [MCP thread events](../mcp-thread-events/README.md). Hosted chats, remote sessions and the native catalog are unchanged.

First use case: [OpenMessageBoard](https://omb.pub/mcp) advertises `board.message_created`, `inbox.item_created` and `board.task_updated` with webhook and poll delivery. A client subscribed to `board.message_created` on a board through OpenWork hears about other members' messages.

## Contract

Forwarding uses the existing `/mcp/agent` handlers, so it speaks both dialects that the native publisher already answers: the `io.modelcontextprotocol/events` extension of [SEP-3415](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/3415) and the legacy `events` capability of the [ChatGPT webhook profile](https://developers.openai.com/plugins/build/mcp-events).

- **Names.** A forwarded event is named `mcp:<connectionId>:<event>`, the same way Connect names forwarded tools, so two servers' events cannot collide. Names over 256 characters are left out.
- **`events/list`** returns OpenWork's own catalog, then every event that each connection usable by this member advertises with `webhook` or `poll` delivery. Delivery lists only those two modes. Descriptions and schemas are passed through from the server as data. Each connection is read with the member's credentials, at most ten catalog pages, eight connections at a time, eight seconds each. A connection that fails or does not support Events is left out. The merged list is one page.
- **`events/poll`** is passed through to the server with the member's credentials, the server's own event name and the client's cursor. The returned cursor is the server's. Den stores nothing for polling and does not read the cursor. Polling a server that does not offer poll delivery returns that server's error.
- **`events/subscribe` and `events/unsubscribe`** with `delivery.mode: "webhook"` follow the native publisher's rules for the client side.

Usable connections are the ones Connect would offer the same token: the member's grants, the token's withheld connections, readiness of the member's own sign-in, and no pending issuer review. The server keeps deciding access with the member's own credentials; its refusals are returned with their code.

## Subscribe and deliver

1. Den checks the connection, finds the event in the server's catalog with webhook delivery, and checks the arguments against its input schema.
2. Den verifies the client's callback with a signed challenge, exactly as for native events: same deterministic subscription identity, TTL clamp, secret rotation, 20 subscriptions per member and 20 requests per minute.
3. Den subscribes upstream with its own receiver, `/v1/mcp-events/forwarded/<id>`, and its own random `whsec_` secret. The upstream URL and secret never reach the client; the client's URL and secret never reach the server.
4. The receiver is the shared thread-events receiver: Standard Webhooks signature over the raw body, five-minute timestamp window and 256 KiB cap. An accepted event is queued once per upstream `eventId` with the forwarded name. The native delivery worker re-signs it with the client's secret and posts it, with the same retries, address pinning, encryption at rest, payload clearing and seven-day pruning. `x-mcp-subscription-id` is the client's subscription id. The `webhook-id` is Den's delivery id; the payload keeps the server's `eventId`.
5. `gap` envelopes are passed through. A `terminated` envelope is passed through with its code, message and object `data`, and ends the client's subscription.

Den renews the upstream subscription before its `refreshBefore` while the client's subscription lives, keeping the same receiver and secret. Refreshing the client subscription refreshes upstream too. Unsubscribe stops delivery at once and cancels upstream with the member's credentials; expiry does the same through the worker. Before each delivery and each received event, Den checks that the member can still use the connection. If not, the receiver answers 410 and the client gets one terminated notice.

Payloads carry other members' content. Den treats them as untrusted data: they are stored encrypted until delivered, never logged, and never added to instructions or tool descriptions.

## Limits

- At most 100 events per client subscription; the next one terminates it with `limit: "events"`.
- No replay: a new upstream subscription starts with `cursor: null`, and renewals do not send a cursor.
- If upstream cancellation fails, or the member has lost access or their sign-in, Den stops locally and does not retry; the server's own lease bounds the leftover subscription, and Den's receiver refuses its callbacks.
- If renewal keeps failing until the upstream lease lapses, the client subscription is terminated.
- Losing access to a per-member API-key connection removes the member's key, so they must add it again after access is restored.

Phase 2, not built: buffering events from webhook-only servers so poll clients can read them. Also out of scope: `events/stream`, and the OpenWork desktop consuming events.

## What is not verified

`test/api/mcp-events-forwarding.api.test.ts` runs against a fake MCP server with per-member API keys and a fake client callback. It covers listing, poll pass-through, webhook relay, renewal, gap and terminated controls, access scoped to the member, revocation, unsubscribe and expiry cancelling upstream, and secrets never crossing over. It has not been tried against omb.pub, ChatGPT or any other real MCP client or server.
