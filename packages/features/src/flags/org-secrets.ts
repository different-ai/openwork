import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Organization secrets: blind use across connectors, hosts and SSH",
  description: "Admins store write-only secrets under Organization › Secrets, lock each one to a secret type, an exact target and an execution boundary, and allow blind use for people, teams and agents with Allow, Ask or Block rules. Nobody and no agent can read or download a saved value; SSH keys always sign challenges in Cloud.",
  category: "administration",
  added: "2026-12-01",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/org-secrets/README.md",
  deployments: everywhere,
  default: false,
})
