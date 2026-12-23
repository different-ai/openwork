import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Workbot admin pane",
  description: "Manage Workbot defaults and team changes in one pane under Manage instead of editing them inside Teams.",
  category: "workbot",
  added: "2026-12-12",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/workbot-admin-pane/README.md",
  deployments: ["cloud", "self_hosted"],
  graduatedOn: ["cloud"],
  default: false,
})
