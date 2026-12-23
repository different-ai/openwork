import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Settings: Control map",
  description: "Admins can inspect installation requirements, manage Automation and Workbot policies and copy setup steps. Platform admins can check services.",
  category: "administration",
  added: "2026-12-11",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/deployment-capabilities-view/README.md",
  deployments: everywhere,
  default: false,
})
