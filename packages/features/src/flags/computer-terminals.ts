import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Computer terminals",
  description: "Connect a computer and reopen a native terminal on it from another device.",
  category: "computerUse",
  added: "2026-12-26",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/computer-terminals/README.md",
  deployments: everywhere,
  default: false,
})
