import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Hold to dictate",
  description: "Hold a configured keyboard shortcut in the foreground session view to dictate into the prompt composer and release to stop without sending.",
  category: "experience",
  added: "2026-12-02",
  since: "2026-12",
  author: "yomgui",
  docs: "docs/features/dictation-push-to-talk/README.md",
  deployments: everywhere,
  graduatedOn: ["cloud"],
  default: false,
})
