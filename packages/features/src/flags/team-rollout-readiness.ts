import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Team rollout checks",
  description: "Check which team members have joined and have an AI Gateway provider assignment.",
  category: "administration",
  added: "2026-12-12",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/team-rollout-readiness/README.md",
  deployments: ["cloud"],
  default: false,
})
