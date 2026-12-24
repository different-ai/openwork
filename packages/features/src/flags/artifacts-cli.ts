import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Artifacts from the command line",
  description: "A member publishes an artifact from a file with `openwork artifacts deploy`, or replaces one they can edit. It is the same artifact the agent builds in chat: a page that opens beside the chat, with no server, timers or network access of its own. Listing, running and sharing artifacts from the command line do not need this.",
  category: "experience",
  added: "2026-12-01",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/artifacts-cli/README.md",
  deployments: ["cloud", "self_hosted"],
  graduatedOn: ["cloud"],
  default: false,
})
