import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Unified file actions",
  description: "Use one shared file-action menu with lazy Open with submenu, consistent OS labels, and Save a copy/Download semantics across chat, side panel, file trees, and attachments. Off: keep existing per-surface menus.",
  category: "experience",
  added: "2026-12-07",
  since: "2026-12",
  author: "yomgui",
  docs: "docs/features/unified-file-actions/README.md",
  deployments: everywhere,
  default: false,
})
