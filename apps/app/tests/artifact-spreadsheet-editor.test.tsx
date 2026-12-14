/** @jsxImportSource react */
import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ComponentProps, ReactNode } from "react";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
const { act, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ArtifactSpreadsheetEditor } = await import("../src/react-app/domains/session/artifacts/artifact-spreadsheet-editor");
const { parseSpreadsheet, serializeSpreadsheet } = await import("../src/react-app/domains/session/artifacts/artifact-spreadsheet-model");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

type EditorProps = ComponentProps<typeof ArtifactSpreadsheetEditor>;
const name = "sheet.xlsx";

function Preview({ grid }: { grid: ReactNode }) {
  const [editing, setEditing] = useState(false);
  return <>
    <button onClick={() => setEditing(!editing)}>{editing ? "Show preview" : "Open spreadsheet"}</button>
    {editing ? grid : <div>Workbook preview</div>}
  </>;
}

async function withEditor(run: (editor: {
  render: (patch?: Partial<EditorProps>) => Promise<void>;
  reopen: () => Promise<void>;
  click: (label: string) => Promise<void>;
  disabled: (label: string) => boolean;
  type: (value: string) => Promise<void>;
  value: () => string | undefined;
}) => Promise<void>, options: Partial<EditorProps> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let edition = 0;
  let editorKey = 0;
  let props: EditorProps = { name, content: await serializeSpreadsheet(name, [["original"]]), onSave: () => {}, ...options };
  async function render(patch: Partial<EditorProps> = {}) {
    if (patch.content && patch.content.data !== props.content.data) edition++;
    props = { ...props, ...patch };
    await act(async () => root.render(
      <QueryClientProvider client={client}>
        <ArtifactSpreadsheetEditor key={editorKey} {...props} renderPreview={(grid) => <Preview key={edition} grid={grid} />} />
      </QueryClientProvider>,
    ));
  }
  function button(label: string) {
    const node = [...host.querySelectorAll("button")].find((item) => item.textContent === label);
    if (!node) throw new Error(`Missing ${label} button`);
    return node;
  }
  try {
    await render();
    await run({
      render,
      reopen: () => { editorKey++; return render(); },
      click: (label) => act(async () => button(label).click()),
      disabled: (label) => button(label).disabled,
      type: (value) => act(async () => {
        const node = host.querySelector("input");
        if (!node) throw new Error("Missing spreadsheet cell");
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(node, value);
        node.dispatchEvent(new Event("input", { bubbles: true }));
      }),
      value: () => host.querySelector("input")?.value,
    });
  } finally {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
  }
}

async function eventually(check: () => void) {
  for (let attempt = 0; attempt < 50; attempt++) {
    await act(async () => { await Bun.sleep(5); });
    try { check(); return; } catch (error) { if (attempt === 49) throw error; }
  }
}

test("keeps the draft dirty after switching to the preview and reopening the grid", async () => {
  let status: string | undefined;
  await withEditor(async (editor) => {
    await editor.click("Open spreadsheet");
    await eventually(() => expect(editor.value()).toBe("original"));
    await editor.type("draft");
    await editor.click("Show preview");
    expect(editor.value()).toBeUndefined();
    expect(status).toBe("dirty");
    await editor.click("Open spreadsheet");
    expect(editor.value()).toBe("draft");
    expect(editor.disabled("Save")).toBe(false);
  }, { onSaveStateChange: (state) => { status = state?.status; } });
});

test("reopening a saved workbook parses the new bytes, not the same-name cached workbook", async () => {
  let saved: EditorProps["content"] | undefined;
  let status: string | undefined;
  await withEditor(async (editor) => {
    await editor.click("Open spreadsheet");
    await eventually(() => expect(editor.value()).toBe("original"));
    await editor.type("saved change");
    await editor.click("Save");
    await eventually(() => expect(status).toBe("clean"));
    await editor.render({ content: saved });
    await editor.reopen();
    await editor.click("Open spreadsheet");
    await eventually(() => expect(editor.value()).toBe("saved change"));
    expect(editor.disabled("Save")).toBe(true);
  }, {
    onSave: (payload) => { saved = payload; },
    onSaveStateChange: (state) => { status = state?.status; },
  });
});

test("saving an earlier draft does not mark newer edits as saved when returning from preview", async () => {
  let saved: EditorProps["content"] | undefined;
  const pending = Promise.withResolvers<void>();
  await withEditor(async (editor) => {
    await editor.click("Open spreadsheet");
    await eventually(() => expect(editor.value()).toBe("original"));
    await editor.type("submitted");
    await editor.click("Save");
    await eventually(() => expect(saved).toBeDefined());
    await editor.type("newer draft");
    await editor.click("Show preview");
    await editor.render({ content: saved });
    await act(async () => {
      pending.resolve();
      expect(await parseSpreadsheet({ name, content: saved! })).toEqual([["submitted"]]);
    });
    await editor.click("Open spreadsheet");
    await eventually(() => {
      expect(editor.value()).toBe("newer draft");
      expect(editor.disabled("Save")).toBe(false);
    });
    await editor.click("Discard");
    expect(editor.value()).toBe("submitted");
  }, { onSave: (payload) => { saved = payload; return pending.promise; } });
});

test("a failed save in preview leaves the draft available to retry", async () => {
  let status: string | undefined;
  let started = false;
  const pending = Promise.withResolvers<void>();
  await withEditor(async (editor) => {
    await editor.click("Open spreadsheet");
    await eventually(() => expect(editor.value()).toBe("original"));
    await editor.type("not saved");
    await editor.click("Save");
    await editor.click("Show preview");
    expect(status).toBe("saving");
    await eventually(() => expect(started).toBe(true));
    await act(async () => pending.reject(new Error("Save failed")));
    await eventually(() => expect(status).toBe("save-failed"));
    await editor.click("Open spreadsheet");
    expect(editor.value()).toBe("not saved");
    expect(editor.disabled("Save")).toBe(false);
  }, {
    onSave: () => { started = true; return pending.promise; },
    onSaveStateChange: (state) => { status = state?.status; },
  });
});
