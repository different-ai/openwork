import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Portable reply copying",
  description: "Copy selected reply text and replies with clean semantic HTML and readable plain text for other apps. Off: keep native selection copy and Markdown message copy.",
  category: "experience",
  added: "2026-11-09",
  since: "2026-11",
  author: "yomgui",
  docs: "docs/features/assistant-prose-clipboard/README.md",
  deployments: everywhere,
  default: false,
})
