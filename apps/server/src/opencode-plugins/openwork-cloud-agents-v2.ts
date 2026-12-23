import { PLUGIN_AGENT_RPC, pluginAgentId } from "@openwork/types/plugin-agents";
import { z } from "zod";

const agentSchema = z.object({
  pluginId: z.string().regex(/^plg_[a-z0-9]+$/),
  configObjectId: z.string().regex(/^cob_[a-z0-9]+$/),
  name: z.string().trim().min(1),
  pluginName: z.string(),
  description: z.string(),
  instructions: z.string().trim().min(1),
  mode: z.enum(["primary", "subagent", "all"]),
});
type Entry = z.infer<typeof agentSchema>;
type Registration = { dispose(): Promise<void> };
type Editor = {
  get(id: string): unknown;
  update(id: string, edit: (agent: Pick<Entry, "name" | "description" | "mode" | "instructions">) => void): void;
};
const empty = { type: "object", properties: {}, additionalProperties: false };
const definition = { id: PLUGIN_AGENT_RPC, methods: { refresh: { input: empty, output: empty } }, events: {} };
export type CloudAgentContext = {
  agent?: { transform(edit: (editor: Editor) => void): Promise<Registration>; reload(): Promise<void> };
  rpc?: { register(schema: typeof definition, handlers: { refresh(): Promise<object> }): Promise<Registration> };
};

export async function registerCloudAgents(context: CloudAgentContext, read: () => Promise<unknown>) {
  const { agent, rpc } = context;
  if (!agent || !rpc) return;
  let closed = false;
  let entries: Entry[] = [];
  let pending = Promise.resolve();
  let published = "[]";
  const registration = await agent.transform(editor => {
    const available = entries.filter(item => !editor.get(pluginAgentId(item.pluginId, item.configObjectId)));
    for (const item of available) {
      const workers = available.filter(other => other.pluginId === item.pluginId && other !== item && other.mode !== "primary");
      const ids = workers.map(worker => [worker.name, pluginAgentId(worker.pluginId, worker.configObjectId)]);
      editor.update(pluginAgentId(item.pluginId, item.configObjectId), target => {
        target.name = item.name;
        target.mode = item.mode;
        target.description = `${item.pluginName}: ${item.description.slice(0, 1024)}`;
        target.instructions = ids.length && item.mode !== "subagent"
          ? `${item.instructions}\n\nFor delegation within this plugin, use these exact subagent IDs (name, ID): ${JSON.stringify(ids)}`
          : item.instructions;
      });
    }
  });
  const refresh = () => {
    pending = pending.catch(() => {}).then(async () => {
      if (closed) return;
      const result = z.object({ agents: z.array(z.unknown()) }).safeParse(await read().catch(() => null));
      if (closed) return;
      entries = (result.data?.agents ?? []).flatMap(value => {
        const parsed = agentSchema.safeParse(value);
        return parsed.success ? [parsed.data] : [];
      });
      const key = JSON.stringify(entries);
      if (key === published) return;
      await agent.reload();
      published = key;
    });
    return pending;
  };
  const handler = await rpc.register(definition, { async refresh() { await refresh(); return {}; } });
  return {
    refresh,
    async dispose() {
      closed = true;
      await handler.dispose();
      await pending.catch(() => {});
      await registration.dispose();
    },
  };
}
