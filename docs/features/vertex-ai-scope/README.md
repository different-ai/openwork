# Vertex AI scope for Google credentials

Enable `vertexAiScope` for an organization that wants Gateway to request Google's Vertex AI scope in place of the Google Cloud scope. A self-hosted deployment sets `DEN_FEATURE_VERTEX_AI_SCOPE=true` on Den API and Gateway.

- With the flag off, Vertex providers keep the Google Cloud scope, and Gemini token counting and existing member sign-ins are unchanged.
- With it on, shared service account, workload identity and member sign-in tokens use the Vertex AI scope. Gateway refuses Gemini token counting, and members who signed in earlier connect again.
- [Limit Google access to Vertex AI](../../../packages/docs/ai-gateway/google-agent-platform.mdx#limit-google-access-to-vertex-ai) covers the Google consent changes.

The flag is a rollout step. Once organizations that rely on token counting or member sign-in have been told, the Vertex AI scope becomes the default and the flag is removed.
