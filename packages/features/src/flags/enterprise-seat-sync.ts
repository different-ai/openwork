import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Enterprise contract seat sync",
  description: "Update the next renewal quantity for approved variable-seat Enterprise contracts without mid-cycle charges or credits.",
  category: "billing",
  added: "2026-12-15",
  since: "2026-12",
  author: "reachjalil",
  docs: "docs/features/enterprise-seat-sync/README.md",
  deployments: ["cloud"],
  default: false,
})
