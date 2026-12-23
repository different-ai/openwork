import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Browser memory saver",
  description: "Unload idle reference pages opened by desktop agents and reload them when needed.",
  category: "computerUse",
  added: "2026-12-23",
  since: "2026-12",
  author: "reachjalil",
  docs: "docs/features/browser-memory-saver/README.md",
  deployments: everywhere,
  default: false,
})
