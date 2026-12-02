import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Synchronous PR on push approval",
  description: "Stages a short-lived encrypted change set when Cloud coding requests push approval so clicking Allow once (or approving from the CLI) commits to GitHub and opens the pull request immediately without waking a cloud computer.",
  category: "workbot",
  added: "2026-12-01",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/cloud-coding-sync-approve/README.md",
  deployments: ["cloud"],
  default: false,
})
