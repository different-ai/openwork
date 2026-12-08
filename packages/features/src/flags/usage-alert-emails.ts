import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Usage alert emails",
  description: "Emails about nearing the weekly Auto allowance or an AI Gateway spending limit, or a jump in an organization's model spend. Also lets owners know when several members set up the same connector separately.",
  category: "billing",
  added: "2026-12-07",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/lifecycle-emails/README.md",
  deployments: ["cloud"],
  default: false,
})
