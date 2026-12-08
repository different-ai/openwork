import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Federated inference credentials",
  description: "Use short-lived credentials for customer-owned Bedrock roles and Vertex service accounts.",
  category: "models",
  added: "2026-12-08",
  since: "2026-12",
  author: "reachjalil",
  docs: "docs/features/gateway-cloud-federation/README.md",
  deployments: ["cloud", "self_hosted"],
  default: false,
})
