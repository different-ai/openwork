import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Library connector for assistant directories",
  description: "People can connect a supported assistant to read skills and saved workflow results they can access in OpenWork.",
  category: "connect",
  added: "2026-12-09",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/mcp-library/README.md",
  deployments: ["cloud"],
  default: false,
})
