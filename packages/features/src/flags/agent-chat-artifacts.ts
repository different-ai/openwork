import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Agent chat artifacts",
  description: "Personal agent chats can create files and OpenWork artifacts, show them as preview cards under replies, and open them beside the chat.",
  category: "workbot",
  added: "2026-12-01",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/agent-chat-artifacts/README.md",
  deployments: ["cloud"],
  default: false,
})
