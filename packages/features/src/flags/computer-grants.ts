import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Shared computer grants",
  description: "An admin creates a named cloud computer that belongs to the organization and grants it to members and agents one by one. A member's own computer can never be granted. Members cannot open a shared computer yet.",
  category: "computerUse",
  added: "2026-11-30",
  since: "2026-11",
  author: "benjaminshafii",
  docs: "docs/features/computer-grants/README.md",
  deployments: ["cloud"],
  default: false,
})
