import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Durable desktop analytics",
  description: "Retry desktop analytics after offline periods and count interrupted native launches.",
  category: "experience",
  added: "2026-12-02",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/durable-desktop-analytics/README.md",
  deployments: ["cloud"],
  default: false,
})
