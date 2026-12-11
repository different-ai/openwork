# OpenWork Library

- Feature: `mcpLibrary`
- Deployment: OpenWork Cloud. Off by default.
- Owner: `@benjaminshafii`

OpenWork Library is a read-only MCP connector for assistant directories. A signed-in member can see the workspace attached to their connection and read the skills and saved workflow results they can already access. It has six fixed tools: `get_workspace`, `list_skills`, `get_skill`, `get_skill_file`, `list_workflows` and `get_workflow_result`. It cannot run workflows or change workspace data. The existing `/mcp/agent` endpoint stays separate.

**Keep this flag off in production until the security review is complete and the directory listings are ready.**

A connection receives Library access only when it asks for the `library:read` scope, or connects through the Library address. Existing clients keep the scopes they had before. A connection made through the Library address can never hold the Agent scopes.

## Try it locally

1. Start a local Den API in cloud deployment mode. Confirm that `/mcp/library` and both metadata URLs below return `404` with the flag off.
2. As a platform admin, turn `mcpLibrary` on for everyone under Features in `/admin`, or send `PUT /v1/admin/features/mcpLibrary` with `{ "enabled": true }`. An organization override does not publish the endpoint.
3. Read `/.well-known/oauth-protected-resource/mcp/library` and `/mcp/library/.well-known/oauth-protected-resource`. Both should list the same Library resource, OpenWork sign-in issuer, `library:read` and `offline_access`.
4. Point an OAuth-capable MCP client at `/mcp/library`. Sign in to a test workspace and explicitly request `library:read offline_access`. List the six tools, call `get_workspace` to check the connected workspace and member, then read a skill and a saved workflow result. A Library-only token must be refused at `/mcp/agent`, and an Agent-only token must be refused at `/mcp/library`.
5. Turn the flag off and check that the transport and both metadata endpoints return `404` again, even with a valid Library token.

Turning the flag off blocks new requests. It does not revoke OAuth grants or delete workspace data. Watch for unexpected `404` responses, sign-in failures, scope refusals and reports of missing or unexpected data. Record status and request IDs, not credentials or tool results.
