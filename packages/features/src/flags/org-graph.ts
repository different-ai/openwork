import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Organization map in OpenCode",
  description: "In OpenCode with the OpenWork plugin, /graph opens a live map of the organization: teams, people, invitations, agents, connectors, model providers, computers and spending limits, and how they connect. It shows only what the signed-in person can already see in OpenWork, and changes nothing.",
  category: "experience",
  added: "2026-11-30",
  since: "2026-11",
  author: "benjaminshafii",
  docs: "docs/features/org-graph/README.md",
  deployments: ["cloud", "self_hosted"],
  default: false,
})
