# Vertex AI scope for Google credentials

Each Vertex provider chooses its own Google access in the provider editor: **Vertex AI only** or **Google Cloud (legacy)**. `vertexAiScope` now only sets the default for providers that have no saved choice. A self-hosted deployment sets `DEN_FEATURE_VERTEX_AI_SCOPE=true` on Den API and Gateway.

- With the flag off, a provider without a saved choice keeps the Google Cloud scope, and Gemini token counting and existing member sign-ins are unchanged.
- With it on, a provider without a saved choice uses the Vertex AI scope. Gateway refuses Gemini token counting, and members who signed in earlier connect again.
- A provider's own choice always wins over the flag.
- [Limit Google access to Vertex AI](../../../packages/docs/ai-gateway/google-agent-platform.mdx#limit-google-access-to-vertex-ai) covers the Google consent changes.

The flag stays so organizations that turned it on before the per-provider choice keep the Vertex AI scope.
