import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Cloud chats",
  description: "Members with OpenWork Web can start and continue the same Cloud chats in Desktop and on the web. Local chats stay on this computer.",
  category: "experience",
  added: "2026-12-14",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/cloud-chats/README.md",
  deployments: ["cloud"],
  default: false,
})
