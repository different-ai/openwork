import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Ended sandbox notice",
  description: "Tell members when their sandbox trial has ended, in the app and by email, and who can reopen it.",
  category: "experience",
  added: "2026-11-25",
  since: "2026-11",
  author: "reachjalil",
  docs: "docs/features/ended-sandbox-notice/README.md",
  deployments: everywhere,
  graduatedOn: ["cloud"],
  default: false,
})
