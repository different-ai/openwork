import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "First launch intro",
  description: "The first time someone opens the desktop app, a short animation shows where they work, chat, play and share, then settles into the chat screen.",
  category: "experience",
  added: "2026-12-29",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/first-launch-intro/README.md",
  deployments: ["cloud", "self_hosted"],
  default: false,
})
