import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Forward MCP Events",
  description: "MCP clients connected to OpenWork can list, poll and subscribe to events from the organization's connected MCP servers, using each member's own sign-in.",
  category: "connect", added: "2026-12-01", since: "2026-12", author: "reachjalil",
  docs: "docs/features/mcp-events-forwarding/README.md", deployments: everywhere, default: false,
})
