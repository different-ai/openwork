import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Durable engine for Personal Agent chats",
  description: "Personal Agent chats can summarize older parts of long conversations to make room for more context, and in-progress replies can continue after the runner restarts.",
  category: "workbot",
  added: "2026-12-07",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/runner-durable-engine/README.md",
  deployments: ["cloud", "self_hosted"],
  graduatedOn: ["cloud"],
  default: false,
})
