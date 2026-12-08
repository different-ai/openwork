import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Usage alert emails",
  description: "Emails that warn before a limit is hit: 80% of the weekly free model allowance, 80% of an AI Gateway spending limit, and a sudden jump in an organization's model spend. Also the nudge toward a better way of doing something a person does by hand.",
  category: "billing",
  added: "2026-12-07",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/lifecycle-emails/README.md",
  deployments: ["cloud"],
  default: false,
})
