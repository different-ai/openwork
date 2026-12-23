import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Desktop: parent-owned side chats",
  description: "Side chats started from a conversation appear below their parent in the sidebar. Reopen them in a side pane or move them to the top level.",
  category: "experience",
  added: "2026-12-04",
  since: "2026-12",
  author: "yomgui",
  docs: "docs/features/parent-side-chats/README.md",
  deployments: everywhere,
  default: false,
})
