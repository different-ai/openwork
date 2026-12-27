import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, lazy, type ComponentType, type ReactNode } from "react";
import { DesktopViewProvider, type DesktopViewBinding, type DesktopViewProps } from "../src/react-app/kernel/desktop-views";
import type { TextComposerProps } from "../src/react-app/kernel/text-composer-slot";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownsDom) await GlobalRegistrator.unregister();
});

const { createRoot } = await import("react-dom/client");
const { SidebarProvider } = await import("../src/components/ui/sidebar");
const { SidebarNewSession } = await import("../src/react-app/shell/sidebar-chrome");
const { TextComposer } = await import("../src/react-app/domains/session/surface/composer/text-composer");

async function withRoot(run: (ui: {
  container: HTMLElement;
  render: (children: ReactNode) => Promise<void>;
  click: (selector: string) => Promise<void>;
  errors: unknown[];
}) => Promise<void>) {
  const container = document.createElement("div");
  document.body.append(container);
  const errors: unknown[] = [];
  const root = createRoot(container, { onCaughtError: error => errors.push(error) });
  const client = new QueryClient();
  try {
    await run({
      container, errors,
      async render(children) {
        await act(async () => root.render(<QueryClientProvider client={client}>{children}</QueryClientProvider>));
      },
      async click(selector) {
        const button = container.querySelector<HTMLButtonElement>(selector);
        if (!button) throw new Error(`Missing button: ${selector}`);
        await act(async () => button.click());
      },
    });
  } finally {
    await act(async () => root.unmount());
    client.clear();
    container.remove();
  }
}

function Composer(props: Partial<TextComposerProps>) {
  return <TextComposer label="Draft" draft="Hello" onDraftChange={() => {}} onSend={() => {}}
    sendLabel="Send message" sending={false} disabled={false}
    tools={{ loading: false, skills: [], connections: [], onManage: () => {} }}
    images={{ items: [], busy: false, onAdd: () => {}, onRemove: () => {} }}
    {...props} />;
}

const attach: DesktopViewBinding = {
  key: "composer.attach", version: 1,
  value: ({ label, disabled, onAttach }) => <button data-attach disabled={disabled} onClick={onAttach}>{label}</button>,
};
const send: DesktopViewBinding = {
  key: "composer.send", version: 1,
  value: ({ mode, label, disabled, onClick }) => <button data-mode={mode} disabled={disabled} onClick={onClick}>{label}</button>,
};

test("the real composer swaps attachment and send independently and restores both in place", () =>
  withRoot(async ({ container, render, click }) => {
    let sent = 0;
    let picked = 0;
    const composer = <Composer onSend={() => { sent++; }} />;
    const show = (bindings: DesktopViewBinding[]) => render(
      <DesktopViewProvider bindings={bindings}>{composer}</DesktopViewProvider>,
    );
    const plus = "[data-composer-plus-trigger]";
    const submit = 'button[aria-label="Send message"]';
    await render(composer);
    expect(container.querySelector(plus)).not.toBeNull();
    await click(submit);
    expect(sent).toBe(1);

    await show([attach]);
    const editor = container.querySelector("[contenteditable=true]");
    expect(editor).not.toBeNull();
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("Missing file picker");
    input.click = () => { picked++; };
    expect(container.querySelector(plus)).toBeNull();
    expect(container.querySelector(submit)).not.toBeNull();
    await click("[data-attach]");
    expect(picked).toBe(1);

    await show([send]);
    expect(container.querySelector(plus)).not.toBeNull();
    expect(container.querySelector(submit)).toBeNull();
    await click('[data-mode="send"]');
    expect(sent).toBe(2);

    await show([]);
    expect(container.querySelector("[data-attach], [data-mode]")).toBeNull();
    expect(container.querySelector(plus)).not.toBeNull();
    expect(container.querySelector("[contenteditable=true]")).toBe(editor);
    await click(submit);
    expect(sent).toBe(3);
  }));

test("Original retains the host shortcut and follows live props only inside its provider", () =>
  withRoot(async ({ container, render, click }) => {
    const created: string[] = [];
    const decorate: DesktopViewBinding = {
      key: "sidebar.newSession", version: 1,
      value: ({ Original, label }) => <div data-decorated={label}><Original /></div>,
    };
    const show = (label: string) => render(<SidebarProvider>
      <DesktopViewProvider bindings={[decorate]}>
        <SidebarNewSession label={label} onCreate={() => created.push(label)} />
      </DesktopViewProvider>
      <SidebarNewSession label="Outside" onCreate={() => created.push("outside")} />
    </SidebarProvider>);
    await show("First");
    const selector = "[data-decorated] [data-sidebar-new-chat]";
    const original = container.querySelector(selector);
    expect(original?.getAttribute("aria-keyshortcuts")).toMatch(/^(Meta|Control)\+N$/);
    expect(container.querySelectorAll("[data-decorated]")).toHaveLength(1);
    await show("Second");
    expect(container.querySelector(selector)).toBe(original);
    expect(original?.getAttribute("aria-label")).toBe("Second");
    await click(selector);
    await click('[data-sidebar-new-chat][aria-label="Outside"]');
    expect(created).toEqual(["Second", "outside"]);
  }));

test("a failed send replacement falls back locally, follows stop mode and accepts a new component", () =>
  withRoot(async ({ container, render, click, errors }) => {
    const failure = new Error("Replacement failed");
    const broken: DesktopViewBinding = { key: "composer.send", version: 1, value: () => { throw failure; } };
    let stopped = 0;
    const show = (button: DesktopViewBinding, running: boolean) => render(
      <DesktopViewProvider bindings={[attach, button]}>
        <Composer onStop={running ? () => { stopped++; } : undefined} />
      </DesktopViewProvider>,
    );
    await show(broken, false);
    expect(errors).toEqual([failure]);
    expect(container.querySelector('[aria-label="Send message"]')).not.toBeNull();
    expect(container.querySelector("[data-attach]")).not.toBeNull();
    await show(broken, true);
    await click('[aria-label="Stop"]');
    expect(stopped).toBe(1);
    expect(errors).toHaveLength(1);
    await show(send, true);
    await click('[data-mode="stop"]');
    expect(stopped).toBe(2);
  }));

test("a suspended replacement keeps the sidebar action usable until it is ready", () =>
  withRoot(async ({ container, render, click }) => {
    const pending = Promise.withResolvers<{ default: ComponentType<DesktopViewProps<"sidebar.newSession">> }>();
    const binding: DesktopViewBinding = { key: "sidebar.newSession", version: 1, value: lazy(() => pending.promise) };
    let created = 0;
    await render(<SidebarProvider>
      <DesktopViewProvider bindings={[binding]}>
        <SidebarNewSession onCreate={() => { created++; }} />
      </DesktopViewProvider>
    </SidebarProvider>);
    await click("[data-sidebar-new-chat]");
    expect(created).toBe(1);
    await act(async () => pending.resolve({
      default: ({ label, onCreate }) => <button data-new onClick={onCreate}>{label}</button>,
    }));
    expect(container.querySelector("[data-sidebar-new-chat]")).toBeNull();
    await click("[data-new]");
    expect(created).toBe(2);
  }));

test("disabled controls withhold host actions even if replacements ignore disabled", () =>
  withRoot(async ({ container, render, click }) => {
    let calls = 0;
    const action = () => { calls++; };
    const bindings: DesktopViewBinding[] = [
      { key: "composer.attach", version: 1, value: ({ onAttach }) => <button data-attach onClick={onAttach} /> },
      { key: "composer.send", version: 1, value: ({ onClick }) => <button data-send onClick={onClick} /> },
      { key: "sidebar.newSession", version: 1, value: ({ onCreate }) => <button data-new onClick={onCreate} /> },
    ];
    await render(<DesktopViewProvider bindings={bindings}>
      <Composer disabled onSend={action} />
      <SidebarProvider><SidebarNewSession disabled onCreate={action} /></SidebarProvider>
    </DesktopViewProvider>);
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("Missing file picker");
    input.click = action;
    await click("[data-attach]");
    await click("[data-send]");
    await click("[data-new]");
    expect(calls).toBe(0);
  }));
