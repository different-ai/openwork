import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Workbot settings page",
  description: "Workbot in the Den sidebar opens your own Workbot settings (what it checks, what it reads, your hours) with Open Workbot at the top, instead of going straight to the chat.",
  category: "workbot",
  added: "2026-12-02",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/workbot-settings-page/README.md",
  deployments: ["cloud", "self_hosted"],
  graduatedOn: ["cloud"],
  default: false,
})
