import { Effect } from "effect";

const empty = { type: "object", properties: {}, additionalProperties: false };
const definition = {
  id: "fixture.mcp-tools",
  methods: {
    list: {
      input: empty,
      output: { type: "object", properties: { tools: { type: "array", items: { type: "string" } } }, required: ["tools"] },
    },
    call: {
      input: { type: "object", properties: { sessionID: { type: "string" }, agent: { type: "string" } }, required: ["sessionID", "agent"] },
      output: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    },
  },
  events: {},
};

export default {
  id: definition.id,
  effect: (ctx) => Effect.gen(function* () {
    yield* ctx.rpc.register(definition, {
      list: () => Effect.map(ctx.tool.list(), tools => ({
        tools: tools.filter(tool => tool.options?.namespace === "fixture").map(tool => tool.id).sort(),
      })),
      call: ({ sessionID, agent }) => Effect.gen(function* () {
        const tool = (yield* ctx.tool.list()).find(tool => tool.id === "fixture_added");
        if (!tool) throw new Error("Expected the new fixture tool");
        const result = yield* tool.execute({}, {
          sessionID, agent, messageID: "msg_fixture", id: "call_fixture",
          progress: () => Effect.void,
          tool: { call: () => Effect.die("Unexpected nested tool call") },
        });
        const text = typeof result.content === "string" ? result.content : result.content?.find(part => part.type === "text")?.text;
        return { text };
      }),
    });
  }),
};
