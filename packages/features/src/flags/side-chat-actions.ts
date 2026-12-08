import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Desktop: unified side chat actions and drafts",
  description: "Gives split side chats the same title menu, quick archive button, pane-focused shortcuts and draft-first creation as main chats.",
  category: "experience",
  added: "2026-12-07",
  since: "2026-12",
  author: "yomgui",
  docs: "docs/features/side-chat-actions/README.md",
  deployments: everywhere,
  default: false,
})
