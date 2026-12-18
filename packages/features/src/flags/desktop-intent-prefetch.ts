import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Preload conversations on intent",
  description: "Start loading a conversation sooner when someone pauses over its sidebar row, focuses it with the keyboard or presses it.",
  category: "experience",
  added: "2026-12-17",
  since: "2026-12",
  author: "reachjalil",
  docs: "docs/features/desktop-intent-prefetch/README.md",
  deployments: everywhere,
  default: false,
})
