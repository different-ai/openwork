import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Desktop: reuse a single side pane on click",
  description: "Opening another chat beside the main chat replaces the current right side pane in place instead of adding extra columns, preserving split width and unfinished drafts. Hold Option/Alt or use the menu to open an additional pane.",
  category: "experience",
  added: "2026-12-07",
  since: "2026-12",
  author: "yomgui",
  docs: "docs/features/single-slot-side-pane/README.md",
  deployments: everywhere,
  default: false,
})
