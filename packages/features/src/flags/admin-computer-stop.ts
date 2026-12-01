import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Admin computer stop",
  description: "An admin stops a member's running cloud computer. Its files are saved first, and it starts again by itself the next time the member, or work sent to it, needs it.",
  category: "computerUse",
  added: "2026-11-30",
  since: "2026-11",
  author: "benjaminshafii",
  docs: "docs/features/admin-computer-stop/README.md",
  deployments: ["cloud"],
  default: false,
})
