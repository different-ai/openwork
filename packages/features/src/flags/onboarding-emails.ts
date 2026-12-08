import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Onboarding emails",
  description: "Getting-started emails for new people: a first-task nudge about an hour after sign-up, then connecting an app or the MCP Gateway, then inviting the team and moving to a team plan. Each step checks what the person has already done, and nobody gets more than one lifecycle email in two days.",
  category: "experience",
  added: "2026-12-07",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/lifecycle-emails/README.md",
  deployments: ["cloud"],
  default: false,
})
