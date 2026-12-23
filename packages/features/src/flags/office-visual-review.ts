import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Document delivery and Office previews",
  description: "Open finished reports by title beside chat, preview formatted Office files and check presentations for layout problems.",
  category: "experience",
  added: "2026-12-11",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/office-visual-review/README.md",
  deployments: ["cloud", "self_hosted"],
  graduatedOn: ["cloud"],
  default: false,
})
