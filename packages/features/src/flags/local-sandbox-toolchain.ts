import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Local sandbox developer tools",
  description: "Use a Python and Git toolchain in the local sandbox.",
  category: "computerUse",
  added: "2026-12-01",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/local-sandbox-toolchain/README.md",
  deployments: everywhere,
  default: false,
})
