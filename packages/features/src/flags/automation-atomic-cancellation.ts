import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Automations: preserve outcomes on cancellation",
  description: "Keep a completed Automation's result when cancellation arrives at the same time as completion.",
  category: "automations",
  added: "2026-11-28",
  since: "2026-11",
  author: "benjaminshafii",
  docs: "docs/features/automation-atomic-cancellation/README.md",
  deployments: everywhere,
  default: false,
})
