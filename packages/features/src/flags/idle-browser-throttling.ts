import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Throttle idle browser tabs",
  description: "Let Chromium slow down hidden, idle desktop browser pages between tasks while keeping their contents in memory.",
  category: "computerUse",
  added: "2026-12-23",
  since: "2026-12",
  author: "reachjalil",
  docs: "docs/features/idle-browser-throttling/README.md",
  deployments: everywhere,
  default: false,
})
