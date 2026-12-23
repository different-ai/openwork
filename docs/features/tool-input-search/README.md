# Find connected tools by input name

- **Feature key:** `toolInputSearch` (included on Cloud, opt-in on self-hosted deployments)
- **Deployments:** Cloud and self-hosted
- **Owner:** [benjaminshafii](https://github.com/benjaminshafii)

In `search_capabilities`, if ordinary search finds no result among the selected external MCP connections, Den tries the top-level input property names of the tools the caller is already allowed to see. For example, `thread_ts` can find a tool that accepts a thread timestamp even when the tool name and description don't say so. Den skips short tokens and common terms such as `id`, `name`, `query` and `description`. Nested fields, descriptions, defaults and example values don't figure into matching. Ordinary external results (including connection actions) suppress the fallback; results from other sources still rank above field-only matches.

On self-hosted deployments, enable the flag for a test organization or member. Connect an MCP server with a distinctive top-level property and search for that property with `type: "mcp"`. Compare with the flag off, and try the exact tool name and a generic property like `id` in both states. Field-only search does not change which connections are selected or issue new provider calls. If there are more than 16 eligible connections, narrow the search by connection name to reach connections outside the usual selection cap.

On self-hosted installations, turning the flag off restores ordinary search without affecting tool calls, credentials, permissions or stored data. Before rollout, compare top-five recall on held-out queries, response size, and p95 `search_capabilities` latency (including no-match requests), and confirm provider discovery counts do not increase. Feature usage counts a member when input search produces a fallback result; it doesn't record the query or fields.
