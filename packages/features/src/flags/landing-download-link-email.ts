import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Emailed download link for phone visitors",
  description: "People who open the website on a phone can have the desktop download link emailed to them, so they can install OpenWork once they are at a computer.",
  category: "experience",
  added: "2026-12-01",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/landing-download-link-email/README.md",
  deployments: ["cloud"],
  default: false,
})
