import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Notify you",
  description: "A chat, Automation, agent or the openwork notify command can send the person it runs for a short message. The sender picks the level (interrupt or inbox only) and, if it wants, where it goes: the desktop app, Slack or email. Den stores it, applies limits and duplicate checks, and delivers it. Off, sending answers feature_disabled and the desktop app stops checking.",
  category: "workbot",
  added: "2026-12-02",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/notify/README.md",
  deployments: everywhere,
  graduatedOn: ["cloud"],
  default: false,
})
