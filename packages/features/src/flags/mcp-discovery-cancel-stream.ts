import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Connect: finish canceled server checks",
  description: "Ends the progress stream when a request to check an MCP server is canceled.",
  category: "connect",
  added: "2026-11-28",
  since: "2026-11",
  author: "ben",
  docs: "docs/features/mcp-discovery-cancel-stream/README.md",
  deployments: everywhere,
  default: false,
})
