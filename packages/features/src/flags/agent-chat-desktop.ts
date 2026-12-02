import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Agent chat live browser and computer",
  description: "Personal agent chats with Computer enabled can use a visible cloud browser and desktop, show live preview cards under replies, and open the interactive browser or computer view beside the chat with Take control and Hand back.",
  category: "workbot",
  added: "2026-12-01",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/agent-chat-desktop/README.md",
  deployments: ["cloud"],
  default: false,
})
