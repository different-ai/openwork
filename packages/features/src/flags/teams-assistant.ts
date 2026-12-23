import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "OpenWork in Microsoft Teams",
  description: "Message OpenWork directly or mention it in a Teams channel to start a task and receive replies in Teams.",
  category: "connect",
  added: "2026-12-13",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/teams-assistant/README.md",
  deployments: everywhere,
  default: false,
})
