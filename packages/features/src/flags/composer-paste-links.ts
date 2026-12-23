import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Keep pasted links",
  description: "Preserve meaningful hyperlinks as Markdown when pasting text from other apps. Undo once for plain text, twice to remove the paste. Shift-paste and Paste and Match Style paste plain text directly. Off: keep existing plain-text paste and Undo behavior.",
  category: "experience",
  added: "2026-12-07",
  since: "2026-12",
  author: "yomgui",
  docs: "docs/features/composer-paste-links/README.md",
  deployments: everywhere,
  default: false,
})
