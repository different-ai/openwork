import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Faster artifact opens",
  description: "Open a published artifact faster by loading its view while checking the available tools.",
  category: "experience",
  added: "2026-11-29",
  since: "2026-11",
  author: "benjaminshafii",
  docs: "docs/features/artifact-fast-open/README.md",
  deployments: ["cloud"],
  default: false,
})
