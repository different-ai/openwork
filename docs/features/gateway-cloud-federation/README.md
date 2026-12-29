# Federated inference credentials

Enable `gatewayCloudFederation` for organizations that have established cloud trust. The flag controls setup, connection tests and credential issuance for both providers. Turning it off stops Gateway using cached federated credentials on subsequent requests.

- [Bedrock role setup](../../../packages/docs/ai-gateway/amazon-bedrock.mdx#cross-account-role) covers the broker principal, server-issued external ID, one-organization-per-role rule, organization session tag, guardrails and member attribution.
- [Vertex workload identity](../../../packages/docs/ai-gateway/google-agent-platform.mdx#use-workload-identity-federation) covers the service account, deployment configuration and billing labels.
