import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Microsoft Teams messaging",
  description: "Search Teams messages, read individual messages and send formatted messages with mentions using your Microsoft 365 account.",
  category: "connect",
  added: "2026-12-12",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/teams-messaging/README.md",
  deployments: everywhere,
  default: false,
})
