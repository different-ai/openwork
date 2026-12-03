import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Cookie consent and LinkedIn ad measurement on the website",
  description: "The website loads the LinkedIn Insight Tag to measure ads. Visitors in the EU, EEA, UK and Switzerland are asked first, and everyone can change their choice from Cookie settings in the footer.",
  category: "experience",
  added: "2026-12-02",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/landing-ad-consent/README.md",
  deployments: ["cloud"],
  default: false,
})
