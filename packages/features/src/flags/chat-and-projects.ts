import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Chat and Projects",
  description: "Start chats outside project folders, organize conversations into projects and see recent chats in one list. Switch back to the classic sidebar at any time.",
  category: "experience",
  added: "2026-12-18",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/chat-and-projects/README.md",
  deployments: everywhere,
  default: false,
})
