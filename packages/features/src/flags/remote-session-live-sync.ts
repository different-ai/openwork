import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Remote task live sync and durable session binding",
  description: "Binds remote tasks to their parent chat in Den, keeps a short-lived 20-message transcript tail in Den MySQL for fast opens across restarts and devices, streams status and tail updates over one live connection per window, and answers a connected OpenCode client's check for work the moment work is queued instead of every 3 seconds. Turning it off reverts to status polling, on-demand transcript reads and the 3-second check without losing tasks or drafts.",
  category: "computerUse",
  added: "2026-11-26",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/remote-session-live-sync/README.md",
  deployments: everywhere,
  graduatedOn: ["cloud"],
  default: false,
})
