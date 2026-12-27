import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Preload recent chats",
  description: "Load the latest messages of up to 100 recent chats in the background, so they open right away on the first click.",
  category: "experience",
  added: "2026-12-26",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/preload-recent-chats/README.md",
  deployments: everywhere,
  default: false,
})
