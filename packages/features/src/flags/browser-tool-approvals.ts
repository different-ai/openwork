import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Browser tool approvals",
  description: "Review requests from connected clients in a signed-in browser without opening Desktop.",
  category: "connect",
  added: "2026-12-12",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/browser-tool-approvals/README.md",
  deployments: ["cloud"],
  default: false,
})
