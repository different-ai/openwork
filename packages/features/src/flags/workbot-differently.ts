import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Differently computers in Workbot",
  description: "Workbot computers open on the organization's sandbox link when one is set.",
  category: "workbot",
  added: "2026-12-01",
  since: "2026-12",
  author: "reachjalil",
  docs: "docs/features/workbot-differently/README.md",
  deployments: everywhere,
  default: false,
})
