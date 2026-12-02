import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Differently computers in Workbot",
  description: "Open new Workbot computers on the Differently project configured for this pilot organization.",
  category: "workbot",
  added: "2026-12-01",
  since: "2026-12",
  author: "reachjalil",
  docs: "docs/features/workbot-differently/README.md",
  deployments: everywhere,
  default: false,
})
