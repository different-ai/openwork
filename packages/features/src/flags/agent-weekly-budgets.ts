import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Weekly budgets for agents",
  description: "Lets an admin cap what an agent may spend in a week, for one agent or for every agent in the organization, next to the monthly limit. An agent at its weekly limit starts no new routine runs until the next week begins. Only routine runs count; chat with an agent does not.",
  category: "workbot",
  added: "2026-11-30",
  since: "2026-11",
  author: "benjaminshafii",
  docs: "docs/features/agent-weekly-budgets/README.md",
  deployments: ["cloud"],
  default: false,
})
