import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Settings: Control map",
  description: "Admins can inspect installation requirements and workspace policies and copy a safe explanation. This does not change access.",
  category: "administration",
  added: "2026-12-11",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/deployment-capabilities-view/README.md",
  deployments: everywhere,
  default: false,
})
