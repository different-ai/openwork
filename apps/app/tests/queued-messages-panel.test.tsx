import { afterAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { QueuedMessagesPanelProps } from "../src/react-app/domains/session/modals/queued-messages-panel";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { frame: motionFrame } = await import("motion/react");
const { QueuedMessagesPanel } = await import("../src/react-app/domains/session/modals/queued-messages-panel");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

async function withPanel(run: (panel: ReturnType<typeof createPanel>) => Promise<void>, options?: Partial<QueuedMessagesPanelProps>) {
  const panel = createPanel(options);
  try {
    await panel.render();
    await run(panel);
  } finally {
    await panel.cleanup();
  }
}

function drafts(...labels: string[]): QueuedMessagesPanelProps["items"] {
  return labels.map((text) => ({ id: text, draft: { text, mode: "prompt", parts: [], attachments: [] } }));
}

function createPanel(options: Partial<QueuedMessagesPanelProps> = {}) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onEdit = mock((_id: string, _text: string) => {});
  const onRemove = mock((_id: string) => {});
  const onSendNow = mock((_id: string) => {});
  const onReorder = mock((ids: string[]) => {
    props.items = [...props.items].sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
    draw();
  });
  let props: QueuedMessagesPanelProps = {
    items: drafts("First", "Second", "Third"),
    onEdit, onRemove, onSendNow, onReorder, ...options,
  };
  const draw = () => root.render(<QueuedMessagesPanel {...props} />);
  function find<T extends HTMLElement>(selector: string) {
    const element = host.querySelector<T>(selector);
    if (!element) throw new Error(`Missing ${selector}`);
    return element;
  }
  return {
    host, onEdit, onRemove, onSendNow, onReorder,
    items: () => props.items,
    async render(patch?: Partial<QueuedMessagesPanelProps>) {
      props = { ...props, ...patch };
      await act(async () => draw());
    },
    rows: () => [...host.querySelectorAll<HTMLElement>("[data-queued-item-id]")],
    handle: (id: string) => find<HTMLButtonElement>(`[data-queued-item-id="${id}"] button[aria-label^="Reorder"]`),
    text: (id: string) => find<HTMLButtonElement>(`[data-queued-item-id="${id}"] button[title="Edit queued message"]`),
    action: (id: string, label: string) => find<HTMLButtonElement>(`[data-queued-item-id="${id}"] button[aria-label="${label}"]`),
    editor: () => find<HTMLTextAreaElement>("textarea"),
    cleanup: async () => { await act(async () => root.unmount()); host.remove(); },
  };
}

test("a held message shows its reason and file name and offers recovery without a local reorder or send shortcut", async () => {
  const restore = mock((_id: string) => {});
  await withPanel(async (panel) => {
    expect(panel.host.textContent).toContain("The computer changed, so this message wasn’t sent.");
    expect(panel.host.textContent).toContain("notes.txt");
    expect(panel.host.querySelector('button[aria-label^="Reorder"]')).toBeNull();
    expect(panel.host.querySelector('button[aria-label="Send now"]')).toBeNull();
    const move = panel.host.querySelector<HTMLButtonElement>('button[title="Move message to draft"]');
    if (!move) throw new Error("Missing draft recovery action");
    await click(move);
    expect(restore).toHaveBeenCalledWith("held");
  }, {
    items: [{ id: "held", draft: { mode: "prompt", text: "Save my notes", parts: [], attachments: [] }, held: "binding_changed", attachmentNames: ["notes.txt"] }],
    onRestore: restore, onSendNow: undefined, onReorder: undefined,
  });
});

const key = (node: HTMLElement, name: string, modifiers: KeyboardEventInit = {}) => act(async () => {
  node.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...modifiers }));
});
const click = (node: HTMLElement) => act(async () => { node.click(); });
const type = (node: HTMLTextAreaElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(node, value);
  node.dispatchEvent(new Event("input", { bubbles: true }));
});

function pointer(target: EventTarget, type: string, y: number, button = 0, isPrimary = true) {
  const event = new PointerEvent(type, { clientX: 10, clientY: y, button, pointerId: 1, pointerType: "mouse", isPrimary, bubbles: true, cancelable: true });
  Object.defineProperties(event, { pageX: { value: 10 }, pageY: { value: y } });
  return target.dispatchEvent(event);
}

const frame = () => new Promise<void>((resolve) => motionFrame.postRender(() => resolve()));

function translateY(row: HTMLElement) {
  return Number(/translateY\((-?[\d.]+)px\)/.exec(row.style.transform)?.[1] ?? 0);
}

async function measureQueue(panel: ReturnType<typeof createPanel>) {
  const list = panel.host.querySelector("ul:last-of-type");
  const scroller = list?.parentElement;
  if (!list || !scroller) throw new Error("Missing queue list or scroll container");
  const height = () => panel.rows().length * 48 + 8;
  // Happy DOM has no Tailwind styles or layout engine.
  const style = document.createElement("style");
  style.textContent = ".overflow-auto { overflow-y: auto; }";
  panel.host.prepend(style);
  Object.defineProperties(scroller, {
    clientHeight: { get: () => Math.min(192, height()) },
    scrollHeight: { get: height },
  });
  scroller.getBoundingClientRect = () => new DOMRect(0, 40, 300, scroller.clientHeight);
  list.getBoundingClientRect = () => new DOMRect(0, 40 - scroller.scrollTop, 300, height());
  for (const row of panel.rows()) {
    row.getBoundingClientRect = () => new DOMRect(0, panel.rows().indexOf(row) * 48 + 48 - scroller.scrollTop + translateY(row), 300, 40);
  }
  await panel.render({ items: [...panel.items()] });
  return scroller;
}

test("reorders with the arrow keys and keeps focus on the moved handle", async () => {
  await withPanel(async (panel) => {
    expect(panel.rows().map((row) => row.dataset.queuedItemId)).toEqual(["First", "Second", "Third"]);
    const first = panel.handle("First");
    const last = panel.handle("Third");
    last.focus();
    await key(last, "ArrowDown");
    first.focus();
    expect(first.getAttribute("aria-label")).toBe("Reorder queued message 1");
    await key(first, "ArrowUp");
    for (const modifier of ["shiftKey", "ctrlKey", "metaKey", "altKey"]) {
      await key(first, "ArrowDown", { [modifier]: true });
    }
    expect(panel.onReorder).not.toHaveBeenCalled();
    await key(first, "ArrowDown");
    expect(panel.onReorder).toHaveBeenNthCalledWith(1, ["Second", "First", "Third"]);
    expect(panel.host.querySelector('[aria-live="polite"]')?.textContent).toBe("Moved queued message to position 2 of 3");
    expect(panel.handle("First")).toBe(first);
    expect(first.getAttribute("aria-label")).toBe("Reorder queued message 2");
    expect(document.activeElement).toBe(first);
    await key(first, "ArrowUp");
    expect(panel.onReorder).toHaveBeenNthCalledWith(2, ["First", "Second", "Third"]);
  });
});

test("requested sends stay pinned in send order while plain drafts reorder only within their group", async () => {
  const [first, second, third, fourth] = drafts("First", "Second", "Third", "Fourth");
  const steer = { owner: "owner", generation: 1, agent: null };
  const items = [first, { ...second, steer: { ...steer, order: 2 } }, third, { ...fourth, steer: { ...steer, order: 1 } }];
  await withPanel(async (panel) => {
    await measureQueue(panel);
    const ids = () => panel.rows().map((row) => row.dataset.queuedItemId);
    expect(ids()).toEqual(["Fourth", "Second", "First", "Third"]);
    const pinned = panel.handle("Second");
    expect(pinned.getAttribute("aria-disabled")).toBe("true");
    expect(pinned.title).toContain("go first");
    await key(pinned, "ArrowDown");
    await act(async () => { pointer(pinned, "pointerdown", 108); await frame(); });
    await movePointer(165);
    await releasePointer(165);
    await key(panel.handle("First"), "ArrowUp");
    expect(panel.onReorder).not.toHaveBeenCalled();
    await key(panel.handle("Third"), "ArrowUp");
    expect(panel.onReorder).toHaveBeenNthCalledWith(1, ["Fourth", "Second", "Third", "First"]);
    expect(panel.host.querySelector('[aria-live="polite"]')?.textContent).toBe("Moved queued message to position 3 of 4");
    await act(async () => { pointer(panel.handle("First"), "pointerdown", 204); await frame(); });
    try {
      await movePointer(194);
      await movePointer(101);
      expect(panel.onReorder).toHaveBeenNthCalledWith(2, ["Fourth", "Second", "First", "Third"]);
      await movePointer(55);
      expect(panel.onReorder).toHaveBeenCalledTimes(2);
      expect(ids()).toEqual(["Fourth", "Second", "First", "Third"]);
    } finally {
      await releasePointer(55);
    }
  }, { items });
});

test("only the primary grip pointer reorders, even across a parent rerender and release outside the rows", async () => {
  await withPanel(async (panel) => {
    await measureQueue(panel);
    const first = panel.handle("First");
    for (const [target, button, isPrimary] of [[panel.text("First"), 0, true], [first, 2, true], [first, 0, false]] as const) {
      await act(async () => {
        pointer(target, "pointerdown", 60, button, isPrimary);
        pointer(window, "pointermove", 118);
        await frame();
        pointer(window, "pointerup", 118);
      });
    }
    expect(panel.onReorder).not.toHaveBeenCalled();
    await act(async () => { expect(pointer(first, "pointerdown", 60)).toBe(false); await frame(); });
    await act(async () => { pointer(window, "pointermove", 74); await frame(); });
    expect(panel.rows()[0].dataset.dragging).toBe("true");
    const latestSend = mock((_id: string) => {});
    await panel.render({ onSendNow: latestSend });
    await act(async () => { pointer(window, "pointermove", 130); await frame(); });
    expect(panel.onReorder).toHaveBeenNthCalledWith(1, ["Second", "First", "Third"]);
    await act(async () => { pointer(window, "pointermove", 210); await frame(); });
    expect(panel.onReorder).toHaveBeenNthCalledWith(2, ["Second", "Third", "First"]);
    await act(async () => { pointer(document.body, "pointerup", 210); await frame(); });
    expect(panel.rows().map((row) => row.dataset.queuedItemId)).toEqual(["Second", "Third", "First"]);
    expect(panel.rows()[2].dataset.dragging).toBeUndefined();
    await click(panel.action("First", "Send now"));
    expect(latestSend).toHaveBeenCalledWith("First");
    expect(panel.onSendNow).not.toHaveBeenCalled();
  });
});

test.each([
  { id: "Second", start: 108, release: 35, order: ["Second", "First", "Third"] },
  { id: "Third", start: 156, release: 90, order: ["First", "Third", "Second"] },
])("keeps the live order when $id is released over the header or a row gap", async ({ id, start, release, order }) => {
  await withPanel(async (panel) => {
    await measureQueue(panel);
    await act(async () => { pointer(panel.handle(id), "pointerdown", start); await frame(); });
    try {
      await act(async () => { pointer(window, "pointermove", start - 10); await frame(); });
      await act(async () => { pointer(window, "pointermove", release); await frame(); });
      expect(panel.onReorder).toHaveBeenCalledWith(order);
    } finally {
      await act(async () => { pointer(document.body, "pointerup", release); await frame(); });
    }
    expect(panel.rows().map((row) => row.dataset.queuedItemId)).toEqual(order);
  });
});

const movePointer = (y: number) => act(async () => { pointer(window, "pointermove", y); await frame(); });
const releasePointer = (y: number) => act(async () => { pointer(window, "pointerup", y); await frame(); });

async function startFirstDrag(panel: ReturnType<typeof createPanel>) {
  await act(async () => { pointer(panel.handle("First"), "pointerdown", 60); await frame(); });
  await movePointer(74);
  const row = panel.rows()[0];
  expect(row.dataset.dragging).toBe("true");
  expect(translateY(row)).not.toBe(0);
  return row;
}

test.each([
  { reason: "sending starts", patch: { sending: true } },
  { reason: "the queue shrinks to one item", patch: { items: drafts("First") } },
])("stops and settles an active drag when $reason", async ({ patch }) => {
  await withPanel(async (panel) => {
    await measureQueue(panel);
    const row = await startFirstDrag(panel);
    await panel.render(patch);
    expect(panel.handle("First").getAttribute("aria-disabled")).toBe("true");
    expect(row.dataset.dragging).toBeUndefined();
    try {
      await movePointer(138);
      expect(panel.onReorder).not.toHaveBeenCalled();
      await act(async () => {
        const deadline = performance.now() + 600;
        while (row.style.transform !== "none" && performance.now() < deadline) await frame();
      });
      expect(row.style.transform).toBe("none");
    } finally {
      await releasePointer(138);
    }
    await panel.render({ items: drafts("First", "Second"), sending: false });
    expect(row.dataset.dragging).toBeUndefined();
  });
});

test("removing the dragged row ends the gesture and leaves the remaining grips usable", async () => {
  await withPanel(async (panel) => {
    await measureQueue(panel);
    const removed = await startFirstDrag(panel);
    await panel.render({ items: panel.items().filter((item) => item.id !== "First") });
    expect(removed.isConnected).toBe(false);
    try {
      await movePointer(130);
      await movePointer(170);
      expect(panel.onReorder).not.toHaveBeenCalled();
      // Start a fresh gesture without a pointerup from the removed row.
      await act(async () => { pointer(panel.handle("Second"), "pointerdown", 60); await frame(); });
      await movePointer(74);
      expect(panel.rows()[0].dataset.dragging).toBe("true");
      await movePointer(130);
      expect(panel.onReorder).toHaveBeenCalledTimes(1);
      expect(panel.onReorder).toHaveBeenCalledWith(["Third", "Second"]);
    } finally {
      await releasePointer(130);
    }
  });
});

test("dragging near the bottom edge auto-scrolls an overflowing queue", async () => {
  await withPanel(async (panel) => {
    const scroller = await measureQueue(panel);
    expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight);
    expect(scroller.scrollTop).toBe(0);
    await act(async () => { pointer(panel.handle("Third"), "pointerdown", 156); await frame(); });
    try {
      await movePointer(171);
      await movePointer(220);
      expect(scroller.scrollTop).toBeGreaterThan(0);
    } finally {
      await releasePointer(220);
    }
  }, { items: drafts("First", "Second", "Third", "Fourth", "Fifth", "Sixth") });
});

test("keeps edit, send now, and remove actions separate from the grip", async () => {
  await withPanel(async (panel) => {
    await click(panel.text("First"));
    const editor = panel.editor();
    expect(editor.value).toBe("First");
    const grip = panel.handle("Second");
    expect(grip.getAttribute("aria-disabled")).toBe("true");
    await key(grip, "ArrowUp");
    expect(panel.onReorder).not.toHaveBeenCalled();
    const newline = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, shiftKey: true });
    await act(async () => { editor.dispatchEvent(newline); });
    expect(newline.defaultPrevented).toBe(false);
    expect(panel.onEdit).not.toHaveBeenCalled();
    await type(editor, "First line\nSecond line");
    await key(editor, "Enter");
    expect(panel.onEdit).toHaveBeenCalledWith("First", "First line\nSecond line");
    expect(grip.getAttribute("aria-disabled")).not.toBe("true");
    await click(panel.text("First"));
    await type(panel.editor(), "Discard this");
    await key(panel.editor(), "Escape");
    expect(panel.host.querySelector("textarea")).toBeNull();
    expect(panel.onEdit).toHaveBeenCalledTimes(1);
    await click(panel.action("Second", "Send now"));
    await click(panel.action("Third", "Remove"));
    expect(panel.onSendNow).toHaveBeenCalledWith("Second");
    expect(panel.onRemove).toHaveBeenCalledWith("Third");
  });
});

test("keeps grips disabled while sending or with only one row", async () => {
  await withPanel(async (panel) => {
    const assertDisabled = async () => {
      const grip = panel.handle("First");
      expect(grip.getAttribute("aria-disabled")).toBe("true");
      await act(async () => { pointer(grip, "pointerdown", 60); pointer(window, "pointermove", 120); await frame(); });
      expect(panel.rows()[0].dataset.dragging).toBeUndefined();
      await key(grip, "ArrowDown");
      expect(panel.onReorder).not.toHaveBeenCalled();
    };
    const first = panel.handle("First");
    first.focus();
    await panel.render({ sending: true });
    expect(document.activeElement).toBe(first);
    await assertDisabled();
    await panel.render({ sending: false, items: [{ id: "First", draft: { mode: "prompt", text: "First", attachments: [], parts: [] } }] });
    await assertDisabled();
  });
});

test("a requested send explains a stop, uncertain delivery and a paused queue without sending automatically", async () => {
  const [item] = drafts("Follow up");
  const items = [{ ...item, steer: { owner: "here", generation: 0, agent: null } }];
  await withPanel(async panel => {
    expect(panel.host.textContent).toContain("Waiting for the chat to stop");
    await panel.render({ requestState: "checking" });
    expect(panel.host.textContent).toContain("Checking whether");
    expect(panel.host.textContent).not.toContain("Send requested");
    await panel.render({ requestState: "paused" });
    expect(panel.host.textContent).toContain("Send now");
    expect(panel.onSendNow).not.toHaveBeenCalled();
    await act(async () => panel.action(item.id, "Send now").click());
    expect(panel.onSendNow).toHaveBeenCalledTimes(1);
    expect(panel.onSendNow).toHaveBeenCalledWith(item.id);
  }, { items, requestState: "stopping" });
});
