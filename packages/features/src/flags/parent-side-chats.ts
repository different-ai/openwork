import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Desktop: parent-owned side chats",
  description: "Side chats started from a conversation stay in its Side chats menu when closed instead of appearing in the sidebar. Manage them from their pane header or move them to the sidebar whenever you want.",
  category: "experience",
  added: "2026-12-04",
  since: "2026-12",
  author: "yomgui",
  docs: "docs/features/parent-side-chats/README.md",
  deployments: everywhere,
  default: false,
})
