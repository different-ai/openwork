import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Searchable tool activity",
  description: "Search your recent tool runs and copy a reference when something goes wrong.",
  category: "connect",
  added: "2026-12-12",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/tool-activity-history/README.md",
  deployments: ["cloud"],
  default: false,
})
