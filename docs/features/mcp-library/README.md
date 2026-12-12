# OpenWork Library

- Deployment: OpenWork Cloud only (generally available).
- Owner: `@benjaminshafii`

OpenWork Library is a read-only MCP connector for assistant directories. A signed-in member can see the workspace attached to their connection and read the skills and saved workflow results they can already access. It has six fixed tools: `get_workspace`, `list_skills`, `get_skill`, `get_skill_file`, `list_workflows` and `get_workflow_result`. It cannot run workflows or change workspace data. The existing `/mcp/agent` endpoint stays separate.

A connection receives Library access only when it asks for the `library:read` scope, or connects through the Library address, and the member consents. Existing clients keep the scopes they had before. A connection made through the Library address can never hold the Agent scopes.

## Try it locally

1. Start a local Den API with `DEN_DEPLOYMENT=cloud`. No platform-admin setup is needed.
2. Read `/.well-known/oauth-protected-resource/mcp/library` and `/mcp/library/.well-known/oauth-protected-resource`. Both should list the same Library resource, OpenWork sign-in issuer, `library:read` and `offline_access`.
3. Point an OAuth-capable MCP client at `/mcp/library`. Sign in to a test workspace and explicitly request `library:read offline_access`. List the six tools, call `get_workspace` to check the connected workspace and member, then read a skill and a saved workflow result. A Library-only token must be refused at `/mcp/agent`, and an Agent-only token must be refused at `/mcp/library`.
4. On a self-hosted deployment, `/mcp/library` and both metadata URLs return `404`, and Library authorization requests are refused.

Watch for unexpected `404` responses on Cloud, sign-in failures, scope refusals and reports of missing or unexpected data. Record status and request IDs, not credentials or tool results.
