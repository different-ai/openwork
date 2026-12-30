type Rule = { whitelist?: string[]; blacklist?: string[] };
type Model = { providerID: string; id: string };
type ModelEditor = {
  list(): readonly Model[];
  remove(provider: string, model: string): void;
};
type Context = {
  options: { providers?: Record<string, Rule>; modelsWithoutTools?: Model[] };
  session: {
    hook(name: "context", callback: (event: { model: Model; tools: Record<string, unknown> }) => void): Promise<{ dispose(): Promise<void> }>;
  };
  model: { transform(callback: (editor: ModelEditor) => void): Promise<{ dispose(): Promise<void> }> };
};

export default {
  id: "openwork.provider-filters",
  async setup(context: Context) {
    const registration = await context.model.transform(editor => {
      for (const model of editor.list()) {
        const rule = context.options.providers?.[model.providerID];
        if (!rule) continue;
        if ((rule.whitelist !== undefined && !rule.whitelist.includes(model.id)) || rule.blacklist?.includes(model.id)) {
          editor.remove(model.providerID, model.id);
        }
      }
    });
    const { modelsWithoutTools } = context.options;
    if (!modelsWithoutTools?.length) return () => registration.dispose();

    const requests = await context.session.hook("context", ({ model, tools }) => {
      if (!modelsWithoutTools.some(item => item.providerID === model.providerID && item.id === model.id)) return;
      for (const name of Object.keys(tools)) delete tools[name];
    });
    return async () => {
      await requests.dispose();
      await registration.dispose();
    };
  },
};
