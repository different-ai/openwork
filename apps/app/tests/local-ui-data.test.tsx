import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { interceptRequests } from "./composition-fetch";
import example from "../../../examples/modules/composition/quiet.json";

const own = !GlobalRegistrator.isRegistered;
if (own) GlobalRegistrator.register({ url: "http://localhost/" });
const actBefore = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { createRoot } = await import("react-dom/client");
const { ModulesContext } = await import("../src/react-app/kernel/modules/runtime");
const { CompositionProvider } = await import("../src/react-app/shell/control/composition-provider");
const { OpenworkControlProvider } = await import("../src/react-app/shell/control/control-provider");
const { TextToolAggregateGroup } = await import("../src/components/chat/text-tool-aggregate-group");

afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actBefore);
  if (own) await GlobalRegistrator.unregister();
});

test("the local provider applies and withdraws Quiet in place and honors reviewed choices without services", async () => {
  const before = process.env.OPENWORK_UI_DATA_ENABLED;
  process.env.OPENWORK_UI_DATA_ENABLED = "1";
  const cache = new QueryClient();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const requests: string[] = [];
  let input: unknown = { format: 1, revision: 1, release: null };
  const transport = interceptRequests(async url => {
    requests.push(String(url));
    return Response.json(input);
  });
  const refresh = async (candidate: unknown) => {
    input = candidate;
    await act(async () => {
      await cache.refetchQueries({ queryKey: ["local-ui-data"] });
      await Bun.sleep(5);
    });
  };
  const current = () => true;
  const render = async (enabled: boolean) => {
    await act(async () => root.render(<MemoryRouter>
      <QueryClientProvider client={cache}>
        <OpenworkControlProvider>
          <ModulesContext.Provider value={{ enabled, modules: [], current, revision: 0, layout: null, setLayout() {}, run: async () => "" }}>
            <CompositionProvider scope="local" workspace="demo" reviewing={false}>
              <textarea />
              <TextToolAggregateGroup parts={[{
                type: "dynamic-tool", toolName: "read", toolCallId: "success", state: "output-available",
                input: { path: "/demo/plan.txt" }, output: "Read file /demo/plan.txt, lines 1-1\n1: Plan",
              }]} />
              <TextToolAggregateGroup parts={[{
                type: "dynamic-tool", toolName: "read", toolCallId: "failed", state: "output-error",
                input: { filePath: "/demo/missing.txt" }, errorText: "missing",
              }]} />
            </CompositionProvider>
          </ModulesContext.Provider>
        </OpenworkControlProvider>
      </QueryClientProvider>
    </MemoryRouter>));
  };
  const inspect = async () => {
    const result = await window.__openworkControl?.query({ id: "modules.ui.inspect", args: { path: "tools.group" } });
    if (!result?.ok) throw new Error("Missing UI inspection");
    return result.result;
  };
  const choose = async (owner: string | null) => {
    const view = await inspect();
    if (!view || typeof view !== "object" || !("revision" in view)) throw new Error("Missing revision");
    await act(async () => {
      const reply = await window.__openworkControl?.command({ id: "modules.ui.preview",
        args: { revision: view.revision, edit: { target: "tools.group.results", owner } } });
      expect(reply).toMatchObject({ ok: true, result: { status: "awaiting_review" } });
    });
    const apply = [...document.querySelectorAll("button")].find(button => button.textContent === "Apply changes");
    if (!apply) throw new Error("Missing review");
    await act(async () => apply.click());
  };
  const success = () => host.querySelector('[data-tool-aggregate="success"]');
  try {
    await render(false);
    expect(requests).toEqual([]);
    await render(true);
    await refresh(input);
    const field = host.querySelector("textarea");
    if (!field) throw new Error("Missing draft");
    field.focus();
    field.value = "Keep typing";
    field.setSelectionRange(4, 6);
    const failure = host.querySelector('[data-tool-aggregate="failed"]');
    expect(failure).not.toBeNull();
    expect(success()).not.toBeNull();
    await refresh({ ...example, revision: 3 });
    expect(success()).toBeNull();
    const hidden = await inspect();
    expect(hidden).toMatchObject({ uiData: { revision: 3 }, release: null, tree: { children: [
      { id: "tools", children: [{ id: "tools.group", props: { results: "hideSuccessfulReads" }, owners: { results: "data:quiet/reads" } }] },
    ] } });
    for (const candidate of [{ ...example, revision: 10, code: "bad" }, { ...example, revision: 2, release: null }, { ...example, revision: 3, release: null }]) {
      await refresh(candidate);
      expect(success()).toBeNull();
      expect(await inspect()).toEqual(hidden);
    }
    const all = { ...example, revision: 4, release: { ...example.release, settings: { "tools.group.results": "all" } } };
    await refresh(all);
    expect(success()).not.toBeNull();
    await refresh({ ...example, revision: 5 });
    expect(success()).toBeNull();
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("Keep typing");
    expect([field.selectionStart, field.selectionEnd]).toEqual([4, 6]);
    expect(host.querySelector('[data-tool-aggregate="failed"]')).toBe(failure);
    await choose("openwork");
    await refresh({ ...example, revision: 6 });
    expect(success()).not.toBeNull();
    expect(await inspect()).toMatchObject({ decisions: { choose: { "tools.group.results": "openwork" } } });
    await choose(null);
    expect(success()).toBeNull();
    await refresh({ ...example, revision: 7, release: null });
    await refresh({ ...example, revision: 6 });
    expect(success()).not.toBeNull();
    expect(await inspect()).toMatchObject({ uiData: { revision: 7, release: null }, tree: { children: [
      { children: [{ props: { results: "all" }, owners: { results: "openwork" } }] },
    ] } });
    expect(new Set(requests)).toEqual(new Set(["/__openwork_ui_data"]));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    cache.clear();
    transport.mockRestore();
    if (before === undefined) delete process.env.OPENWORK_UI_DATA_ENABLED;
    else process.env.OPENWORK_UI_DATA_ENABLED = before;
  }
});
