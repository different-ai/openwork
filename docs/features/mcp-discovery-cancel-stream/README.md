# Finish canceled MCP server checks

`mcpDiscoveryCancelStream` is off by default in cloud and self-hosted Den. Owner: `ben`.

With it on, canceling a streamed connection discovery request closes the response stream as well as canceling the upstream check. This lets the server finish cleanup without waiting for the client to read more progress events. Completed checks and their results are unchanged.

Enable it for a test organization and confirm that starting a server check, canceling it, and then starting another check still yields the expected progress and result. Watch for incomplete checks or increased discovery errors on requests that were not canceled. Turning the flag off restores the previous cancellation path for new requests; it changes no stored data and does not change a request already in progress.
