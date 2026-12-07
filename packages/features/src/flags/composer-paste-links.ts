import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Keep pasted links",
  description: "Preserve meaningful hyperlinks as Markdown when pasting text from other apps. Off: paste plain text without restoring links. Paste and Match Style always keeps plain text.",
  category: "experience",
  added: "2026-12-07",
  since: "2026-12",
  author: "yomgui",
  docs: "docs/features/composer-paste-links/README.md",
  deployments: everywhere,
  default: false,
})
