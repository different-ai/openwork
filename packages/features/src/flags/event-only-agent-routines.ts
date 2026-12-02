import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Event-only agent routines",
  description: "Create an agent routine for signed listener events without giving it a timer.",
  category: "workbot",
  added: "2026-12-01",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/event-only-agent-routines/README.md",
  deployments: ["cloud"],
  default: false,
  outcomes: true,
})
