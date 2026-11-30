import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Microsoft 365: Teams channels, SharePoint pages, availability and draft editing",
  description: "Let agents read and post Teams channel messages, list chat members, read SharePoint pages, check calendar availability, and edit Outlook drafts.",
  category: "connect", added: "2026-11-29", since: "2026-11", author: "benjaminshafii",
  docs: "docs/features/microsoft-365-collaboration-tools/README.md", deployments: everywhere, default: false,
})
