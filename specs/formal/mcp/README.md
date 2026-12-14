# MCP connection discovery stream

A canceled request must finish its discovery stream even if its client stops reading. For writes that do start, progress events stay in order, and there is at most one terminal event, at the end.

`McpDiscoveryStream.tla` models `streamMcpDiscovery` in `ee/apps/den-api/src/routes/org/mcp-discovery-stream.ts`, called by `POST /v1/mcp-connections/discover/stream` in `mcp-connections.ts`. Source reviewed at `41de1043ce` and against the accompanying flag-gated fix. Discovery progress is one callback at a time: up to six checks (two per server/resource/provider phase, abstracted to sequence numbers), one result or error, one serialized write in flight, one incoming request abort and one independent response abort. `writes` records write invocations, not client delivery. The model assumes discovery eventually returns or throws, runnable promise continuations are eventually scheduled, and aborting Hono's writer eventually releases a pending write. It does not assume continued reads, or a separate response abort after a request abort. It omits payloads and serialization failures, exact HTTP adapter timing and buffering, retries across requests, OAuth, credential state, and the tool proxy.

Run from repository root:

```sh
export PATH=/opt/homebrew/opt/node@24/bin:$PATH
pnpm dlx everystate@0.4.1 specs/formal/mcp/McpDiscoveryStream.tla
pnpm dlx everystate@0.4.1 -config specs/formal/mcp/McpDiscoveryStreamLegacy.cfg specs/formal/mcp/McpDiscoveryStream.tla
```

The flag-on configuration checked `TypeOK`, `OrderedWrites`, and `RequestAbortFinishes` (2,136 generated / 1,018 distinct states, exit 0). The legacy configuration changes only `AbortWriterOnRequest` (3,062 generated / 1,432 distinct states, exit 13 on `RequestAbortFinishes`). In that trace, discovery returns, the queued result starts writing, and the request aborts before the write settles. The abort closes the upstream discovery controller, but not Hono's reader. If the client does not read or cancel the response body, `finally` remains at `await pending`. The same stuck-write mechanism was observed in the regression on a progress write using Hono's actual SSE stream and a local `TransformStream`; no HTTP adapter or external server was involved. With `mcpDiscoveryCancelStream` enabled, the request abort also calls `stream.abort()` and the helper finishes without a client read. Feature off preserves the legacy path.

```sh
MCP_DISCOVERY_TEST_TRACE="$PWD/specs/formal/mcp/discovery-abort.jsonl" \
  pnpm --filter ./ee/apps/den-api exec node --conditions=development --import tsx --test test/mcp-discovery-stream.test.ts
pnpm dlx everystate@0.4.1 conform -hidden 1 -trace specs/formal/mcp/discovery-abort.jsonl specs/formal/mcp/McpDiscoveryStream.tla
```

Conformance matched 10 observations from the flag-on regression. The enqueue and skip of the terminal event are internal promise-chain steps, unobserved by the test; `-hidden 1` permits each where it falls between observations. This is one recorded run, not a proof that the implementation matches the model in every case.
