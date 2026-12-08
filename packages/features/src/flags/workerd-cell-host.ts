import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Workerd cell host",
  description: "Place new artifact databases on the configured workerd host. Existing databases stay on their recorded host.",
  category: "administration",
  added: "2026-12-04",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/workerd-cell-host/README.md",
  deployments: ["cloud"],
  default: false,
})
