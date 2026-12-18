import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Draft during startup",
  description: "Let people start typing a new local task while the desktop runtime connects.",
  category: "experience",
  added: "2026-12-17",
  since: "2026-12",
  author: "reachjalil",
  docs: "docs/features/desktop-early-composer/README.md",
  deployments: everywhere,
  default: false,
})
