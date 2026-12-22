import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Find tools by input name",
  description: "Try input names when no connected tool matches the usual search.",
  category: "connect",
  added: "2026-12-12",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/tool-input-search/README.md",
  deployments: ["cloud", "self_hosted"],
  graduatedOn: ["cloud"],
  default: false,
})
