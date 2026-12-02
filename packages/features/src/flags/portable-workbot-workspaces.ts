import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Portable Workbot workspaces",
  description: "Start with an approved project scaffold and move workspace files to a fresh Workbot computer in the same conversation.",
  category: "workbot",
  added: "2026-12-01",
  since: "2026-12",
  author: "reachjalil",
  docs: "docs/features/portable-workbot-workspaces/README.md",
  deployments: everywhere,
  default: false,
})
