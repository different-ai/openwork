import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Model sign-in with company SSO",
  description: "Members sign in to an organization's LiteLLM with the company's own OpenID Connect sign-in instead of a shared key.",
  category: "administration",
  added: "2026-11-27",
  since: "2026-11",
  author: "benjaminshafii",
  docs: "docs/features/sso-model-sign-in/README.md",
  deployments: ["cloud", "self_hosted"],
  graduatedOn: ["cloud"],
  default: false,
})
