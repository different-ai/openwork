import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Computer sizes",
  description: "An admin chooses small, medium or large when setting up a member's cloud computer. Only the sizes the deployment has set up can be chosen, and an existing computer keeps the size it has.",
  category: "computerUse",
  added: "2026-11-30",
  since: "2026-11",
  author: "benjaminshafii",
  docs: "docs/features/computer-sizes/README.md",
  deployments: ["cloud"],
  default: false,
})
