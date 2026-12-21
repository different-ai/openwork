import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Feature recap emails",
  description: "Sends eligible owners and admins a recap of their organization's use of a feature when a recap is queued in a Den API deploy.",
  category: "experience",
  added: "2026-12-07",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/lifecycle-emails/README.md",
  deployments: ["cloud"],
  default: false,
})
