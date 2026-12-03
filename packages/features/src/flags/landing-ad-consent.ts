import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Cookie consent on the website",
  description: "The website asks visitors in the EU, EEA, UK and Switzerland before PostHog stores anything on their device or the LinkedIn Insight Tag loads. Elsewhere both run by default, and everyone can change their choice from Cookie settings in the footer.",
  category: "experience",
  added: "2026-12-02",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/landing-ad-consent/README.md",
  deployments: ["cloud"],
  default: false,
})
