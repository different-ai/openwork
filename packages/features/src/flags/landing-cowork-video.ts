import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Video on the Claude Cowork alternative page",
  description: "The Claude Cowork alternative page on the website shows a short video of OpenWork, with its chapters available to search engines.",
  category: "experience",
  added: "2026-12-02",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/landing-cowork-video/README.md",
  deployments: ["cloud"],
  default: false,
})
