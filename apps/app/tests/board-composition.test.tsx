import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { join } from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { compose, createPartHost, PublicPart, PublicParts, type ComponentServices, type Release } from "@openwork/ui/modules";
import { SourceButton } from "../src/react-app/kernel/modules/composition";
import { Badge } from "../src/components/ui/badge";

const builder = new URL("../../../packages/module-host/source/build.mjs", import.meta.url);
const { review }: { review(file: string): Promise<{ client: string }> } = await import(builder.href);
const { client } = await review(join(import.meta.dir, "../../../examples/modules/composition/board.json"));
const code = client.replace(/from "(react(?:\/jsx-runtime)?|@openwork\/ui\/modules)"/g,
  (_: string, peer: string) => "from " + JSON.stringify(import.meta.resolve(peer)));
const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
const { default: load } = await import(url);
const release: Release = await load("planner");
URL.revokeObjectURL(url);
const app = release.apps.find(item => item.id === "planner");
if (!app) throw new Error("The reviewed planner app is missing");
const state = { app, workspaceId: "test", recording: false };
const enabled = compose(app, state);
const disabled = compose(app, state, { disabled: ["board/kanban"] });
const primitives = { Button: SourceButton, Badge };
const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
const priorAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
beforeAll(() => {
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
const cleanup: Array<() => void> = [];
afterEach(async () => {
  await act(async () => { for (const close of cleanup.splice(0)) close(); });
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", priorAct);
  if (ownsDom) await GlobalRegistrator.unregister();
});

const list = "board.list@1";
const move = "board.move@1";
const columns = [{ id: "next", name: "Next up" }, { id: "active", name: "In progress" }, { id: "done", name: "Complete" }];
const card = { id: "poster", title: "Sketch a poster", column: "next", revision: "version-one" };
const moved = { ...card, column: "active", revision: "version-two" };
const second = { ...card, id: "palette", title: "Pick colors" };
const initial = { columns, cards: [card, second] };
const updated = { columns, cards: [second, moved] };
function actor() {
  const calls: Array<{ operation: string; input: unknown; signal?: AbortSignal; requestId?: string }> = [];
  const scopes: string[] = [];
  const user = {
    active: true, grants: [list, move], calls, scopes,
    read: async (): Promise<unknown> => initial,
    write: async (): Promise<unknown> => moved,
  };
  const service: ComponentServices = {
    discover: async () => [...user.grants],
    async call(operation, input, signal, requestId) {
      calls.push({ operation, input, signal, requestId });
      if (operation === list) return user.read();
      if (operation === move) return user.write();
      throw new Error("Unexpected operation");
    },
  };
  const host = createPartHost(enabled.parts, () => user.active, undefined, id => {
    scopes.push(id);
    return service;
  });
  return Object.assign(user, { host, operations: () => calls.map(call => call.operation) });
}

async function setup(user = actor()) {
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el);
  cleanup.push(() => { root.unmount(); el.remove(); });
  const draw = async (owner: ReturnType<typeof actor>, active = true) => {
    await act(async () => root.render(
      <PublicParts environment={{ host: owner.host, primitives }} plan={enabled.parts}>
        <PublicPart path="library.view" value={{}} active={active}>
          <input aria-label="Search Library" />
        </PublicPart>
      </PublicParts>,
    ));
  };
  await draw(user);
  function button(label: string) {
    const target = el.querySelector<HTMLButtonElement>('button[aria-label="' + label + '"]');
    if (!target) throw new Error("Missing " + label + " in " + el.textContent);
    return target;
  }
  function select(title = card.title) {
    const target = el.querySelector<HTMLSelectElement>('select[aria-label="Move ' + title + '"]');
    if (!target) throw new Error("Missing card " + title);
    return target;
  }
  const click = async (label: string) => act(async () => button(label).click());
  const change = async (column: string) => act(async () => choose(select(), column));
  return { user, el, draw, select, button, click, change };
}

function choose(select: HTMLSelectElement, value: string) {
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

test("the reviewed client owns only the Library view and toggles or restores native Library", async () => {
  expect(app?.sources).toHaveLength(1);
  expect(app?.sources[0]).toMatchObject({
    id: "board", name: "Project board", permissions: [list, move],
    files: ["board.css", "board.tsx", "cards.ts"],
  });
  expect(enabled.parts.get("library.view")?.render?.owner).toBe("board/kanban");
  const { el, user, draw, select, click } = await setup();
  expect(el.querySelector("h2")?.textContent).toBe("Project board");
  expect(select().closest("section")?.getAttribute("aria-label")).toBe("Next up");
  expect(select().value).toBe("next");
  expect(Array.from(select().options, option => option.label || option.text)).toEqual(columns.map(column => column.name));
  expect(el.querySelector('section[aria-label="Complete"]')?.textContent).toContain("No cards");
  expect(user.calls[0].input).toEqual({});
  expect(user.scopes.every(id => id === "board")).toBe(true);
  expect(JSON.stringify(enabled.report)).not.toContain(card.title);
  await click("Show Library");
  expect(el.querySelector('[aria-label="Search Library"]')).toBeTruthy();
  expect(el.querySelector("select")).toBeNull();
  user.read = async () => updated;
  await click("Show board");
  expect(select().value).toBe("active");
  await act(async () => user.host.commit(disabled.parts));
  expect(el.querySelector('[aria-label="Search Library"]')).toBeTruthy();
  expect(el.querySelector("button")).toBeNull();
  await draw(user, false);
  expect(el.querySelector("select")).toBeNull();
  expect(user.operations()).toEqual([list, list]);
});

test("one keyboard move sends a revision and UUID, stays put until reread and restores focus", async () => {
  const { user, el, select, button } = await setup();
  const write = Promise.withResolvers<unknown>();
  const refresh = Promise.withResolvers<unknown>();
  user.write = () => write.promise;
  user.read = () => refresh.promise;
  const old = select();
  await act(async () => {
    old.focus();
    choose(old, "active");
    choose(select(second.title), "done");
    button("Refresh board").click();
  });
  expect(user.operations()).toEqual([list, move]);
  expect(user.calls[1].input).toEqual({ id: card.id, revision: card.revision, column: "active" });
  expect(user.calls[1].requestId).toMatch(/^[0-9a-f-]{36}$/);
  expect(old.disabled).toBe(true);
  expect(old.value).toBe("next");
  expect(button("Refresh board").disabled).toBe(true);
  expect(select(second.title).disabled).toBe(true);
  await act(async () => write.resolve(moved));
  expect(user.operations()).toEqual([list, move, list]);
  expect(select().value).toBe("next");
  expect(select().disabled).toBe(true);
  await act(async () => refresh.resolve(updated));
  expect(select().closest("section")?.getAttribute("aria-label")).toBe("In progress");
  expect(select().disabled).toBe(false);
  expect(document.activeElement).toBe(select());
  expect(el.querySelector('[role="status"]')?.textContent).toContain("Moved to In progress.");
  user.read = async () => initial;
  user.write = async () => card;
  await act(async () => choose(select(), "next"));
  expect(user.calls[3].input).toEqual({ id: moved.id, revision: moved.revision, column: "next" });
  expect(user.calls[3].requestId).not.toBe(user.calls[1].requestId);
});

test("read-only and revoked access block even synthetic changes and discard previous cards", async () => {
  const user = actor();
  user.grants = [list];
  const { el, select, change, click } = await setup(user);
  expect(select().disabled).toBe(true);
  expect(el.textContent).toContain("View only");
  select().disabled = false;
  await change("active");
  expect(user.operations()).toEqual([list]);
  user.grants = [list, move];
  await click("Refresh board");
  expect(select().disabled).toBe(false);
  user.grants = [list];
  await change("active");
  expect(select().disabled).toBe(true);
  expect(user.operations()).toEqual([list, list, list]);
  user.grants = [move];
  await click("Refresh board");
  expect(el.textContent).toContain("Board access is restricted");
  expect(el.textContent).not.toContain(card.title);
  expect(user.calls).toHaveLength(3);
  await click("Show Library");
  expect(el.querySelector("input")).toBeTruthy();
});

test("a lost receipt reconciles both a committed and a rejected move with no repeat write", async () => {
  const { user, el, select, change, click } = await setup();
  user.write = async () => { throw new Error("Private failure"); };
  user.read = async () => updated;
  await change("active");
  expect(select().value).toBe("active");
  expect(el.textContent).toContain("The card is now in In progress.");
  await change("done");
  expect(select().value).toBe("active");
  expect(el.textContent).toContain("The move wasn’t confirmed");
  expect(el.textContent).not.toContain("Private failure");
  user.read = async () => { throw new Error("Private error"); };
  await change("next");
  expect(el.querySelector('[role="alert"]')?.textContent).toContain("Couldn’t verify the move");
  expect(el.textContent).not.toContain(card.title);
  user.read = async () => initial;
  await click("Refresh board");
  expect(select().value).toBe("next");
  expect(user.operations()).toEqual([list, move, list, move, list, move, list, list]);
});

test("pending actor changes and revoked reads do not leak cards or trigger late service calls", async () => {
  const first = actor();
  const read = Promise.withResolvers<unknown>();
  first.read = () => read.promise;
  const { el, draw, change, click, button } = await setup(first);
  expect(button("Refresh board").disabled).toBe(true);
  expect(el.querySelector('[aria-busy="true"]')).toBeTruthy();
  const secondActor = actor();
  await draw(secondActor);
  expect(first.calls[0].signal?.aborted).toBe(true);
  await act(async () => read.resolve({ columns, cards: [{ ...card, title: "Private alternate task" }] }));
  expect(el.textContent).not.toContain("Private alternate task");
  const write = Promise.withResolvers<unknown>();
  secondActor.write = () => write.promise;
  await change("active");
  const third = actor();
  third.read = async () => ({ columns, cards: [] });
  await draw(third);
  expect(secondActor.calls[1].signal?.aborted).toBe(true);
  await act(async () => write.resolve(moved));
  expect(secondActor.operations()).toEqual([list, move]);
  expect(el.textContent).not.toContain(card.title);
  const revoked = Promise.withResolvers<unknown>();
  third.read = () => revoked.promise;
  await click("Refresh board");
  third.grants = [];
  await act(async () => revoked.resolve(initial));
  expect(el.textContent).not.toContain(card.title);
  expect(el.textContent).toContain("Board access is restricted");
});

test("switching to Library cancels the in-flight read and returning ignores its late response", async () => {
  const user = actor();
  const old = Promise.withResolvers<unknown>();
  user.read = () => old.promise;
  const { el, click, select } = await setup(user);
  await click("Show Library");
  expect(user.calls[0].signal?.aborted).toBe(true);
  expect(el.querySelector('[aria-label="Search Library"]')).toBeTruthy();
  user.read = async () => updated;
  await click("Show board");
  expect(select().value).toBe("active");
  await act(async () => old.resolve(initial));
  expect(select().value).toBe("active");
  expect(user.operations()).toEqual([list, list]);
});

test("a revoked move cannot reveal its receipt and a revoked read prevents reconciliation", async () => {
  const { user, el, select, change, click } = await setup();
  const pending = Promise.withResolvers<unknown>();
  user.write = () => pending.promise;
  user.read = async () => updated;
  await change("active");
  user.grants = [list];
  await act(async () => pending.resolve({ ...moved, title: "Untrusted receipt title" }));
  expect(select().value).toBe("active");
  expect(select().disabled).toBe(true);
  expect(el.textContent).not.toContain("Untrusted receipt title");
  user.grants = [list, move];
  await click("Refresh board");
  const revoked = Promise.withResolvers<unknown>();
  user.write = () => revoked.promise;
  await change("next");
  user.grants = [];
  await act(async () => revoked.resolve(card));
  expect(user.operations()).toEqual([list, move, list, list, move]);
  expect(el.textContent).not.toContain(card.title);
  expect(el.textContent).toContain("Board access is restricted");
});

test("invalid snapshots fail closed and a fresh authorized read can recover", async () => {
  const { user, el, click, select } = await setup();
  for (const bad of [null, { columns, cards: [card, card] }, { columns, cards: [{ ...card, revision: 1 }] },
    { columns: [], cards: [card] }, { columns: [...columns, columns[0]], cards: [] }]) {
    user.read = async () => bad;
    await click("Refresh board");
    expect(el.querySelector('[role="alert"]')).toBeTruthy();
    expect(el.querySelector("select")).toBeNull();
    expect(el.textContent).not.toContain(card.title);
  }
  user.read = async () => ({ columns: [], cards: [] });
  await click("Refresh board");
  expect(el.textContent).toContain("No columns yet.");
  user.read = async () => initial;
  await click("Refresh board");
  expect(select().disabled).toBe(false);
  user.active = false;
  await click("Refresh board");
  expect(el.textContent).not.toContain(card.title);
  expect(el.querySelector('[role="alert"]')).toBeTruthy();
});
