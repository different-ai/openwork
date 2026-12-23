import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Organization sandbox link",
  description: "An organization can choose where its agent computers run.",
  category: "administration",
  added: "2026-12-10",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/sandbox-link/README.md",
  deployments: everywhere,
  default: false,
})
