import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Upload files to Slack",
  description: "An agent in the desktop app can upload files from this computer to a Slack channel or thread as the member, through their connected Slack account. The member approves each upload in the chat first.",
  category: "connect",
  added: "2026-12-08",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/slack-file-uploads/README.md",
  deployments: ["cloud", "self_hosted"],
  graduatedOn: ["cloud"],
  default: false,
})
