import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Database compatibility diagnostics",
  description: "Let installation admins check the database engine, session time zone, and text encoding in Diagnostics.",
  category: "administration",
  added: "2026-12-15",
  since: "2026-12",
  author: "yomgui",
  docs: "docs/features/database-compatibility-diagnostics/README.md",
  deployments: ["self_hosted"],
  default: false,
})
