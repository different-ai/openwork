import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Feature recap emails",
  description: "When a feature leaves beta, a platform admin can send each organization's admins a recap of how their own organization used it.",
  category: "experience",
  added: "2026-12-07",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/lifecycle-emails/README.md",
  deployments: ["cloud"],
  default: false,
})
