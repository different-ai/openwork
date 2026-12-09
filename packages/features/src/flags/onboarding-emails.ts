import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Onboarding emails",
  description: "Getting-started emails about running a first task, connecting an app or the MCP Gateway, and moving to the Team plan. The older invite-your-team email is not behind this flag. Den checks account and workspace activity before sending each email.",
  category: "experience",
  added: "2026-12-07",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/lifecycle-emails/README.md",
  deployments: ["cloud"],
  default: false,
})
