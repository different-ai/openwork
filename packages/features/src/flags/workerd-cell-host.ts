import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Workerd cell host",
  description: "Use workerd for new artifact databases and move the organization’s existing celld databases one at a time.",
  category: "administration",
  added: "2026-12-04",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/workerd-cell-host/README.md",
  deployments: ["cloud"],
  default: false,
})
