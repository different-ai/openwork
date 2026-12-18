import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Reopen the last local conversation",
  description: "Return to the previous conversation in the selected local workspace when opening the desktop app.",
  category: "experience",
  added: "2026-12-17",
  since: "2026-12",
  author: "reachjalil",
  docs: "docs/features/resume-desktop-session/README.md",
  deployments: everywhere,
  default: false,
})
