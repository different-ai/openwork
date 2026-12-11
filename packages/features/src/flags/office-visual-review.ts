import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Office previews and slide review",
  description: "Preview slides, pages and spreadsheets with their formatting, and check generated presentations for layout problems before delivery.",
  category: "experience",
  added: "2026-12-11",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/office-visual-review/README.md",
  deployments: ["cloud", "self_hosted"],
  default: false,
})
