import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Organization secrets: API keys and logins people use without seeing them",
  description: "Admins store API keys and website logins under Organization › Secrets, say which service, program or website each is for, and choose the people, teams and agents who can use it, with Allow, Ask or Block rules and a record of every use. Nobody can read a saved value back; an API key added to requests never leaves OpenWork Cloud.",
  category: "administration",
  added: "2026-12-01",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/org-secrets/README.md",
  deployments: everywhere,
  default: false,
})
