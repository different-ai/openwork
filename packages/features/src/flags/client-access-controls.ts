import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Client access controls",
  description: "Choose narrower permissions for each app that connects to OpenWork.",
  category: "administration",
  added: "2026-12-12",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/client-access-controls/README.md",
  deployments: ["cloud"],
  default: false,
})
