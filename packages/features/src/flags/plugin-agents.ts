import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Shared plugin agents",
  description: "Use shared plugin agents in chat and let them delegate to their subagents without installing files.",
  category: "experience",
  added: "2026-12-14",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/plugin-agents/README.md",
  deployments: everywhere,
  graduatedOn: ["cloud"],
  default: false,
})
