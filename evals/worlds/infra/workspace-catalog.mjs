// A deterministic public model catalog for the disposable Den process.
const original = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url !== "https://models.openworklabs.com/api.json") return original(input, init);
  return Response.json({
    openai: {
      id: "openai", name: "Notebook fixture", npm: "@ai-sdk/openai", env: ["OPENAI_API_KEY"], api: "https://api.openai.com/v1",
      models: { "gpt-4o-mini": {
        id: "gpt-4o-mini", name: "Notebook assistant", cost: { input: 0, output: 0 },
        limit: { context: 128000, output: 8192 }, tool_call: true,
      } },
    },
  });
};
