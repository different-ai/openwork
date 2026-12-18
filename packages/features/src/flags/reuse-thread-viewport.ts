import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Show recent conversations during refresh",
  description: "Display the messages you were reading while OpenWork checks for updates.",
  category: "experience",
  added: "2026-12-17",
  since: "2026-12",
  author: "reachjalil",
  docs: "docs/features/reuse-thread-viewport/README.md",
  deployments: everywhere,
  default: false,
})
