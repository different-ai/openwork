import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, type ReactNode } from "react";
import { createPartHost, PublicParts, type ClientExports } from "@openwork/ui/modules";
import { sessionLayoutPlan } from "./session-layout-plan";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/", width: 390, height: 800 });
const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const { createRoot } = await import("react-dom/client");
const { SidebarProvider } = await import("../src/components/ui/sidebar");
const { TooltipProvider } = await import("../src/components/ui/tooltip");
const { MobileChatNavigation, MobileChatActions } = await import("../src/react-app/domains/session/chat/mobile-chat-navigation");
const { WorkbenchPaneHeader } = await import("../src/react-app/domains/session/chat/workbench-pane-header");
const { SessionHeaderOrigin } = await import("../src/react-app/domains/session/chat/session-header-origin");
const { useSessionFindStore } = await import("../src/react-app/domains/session/surface/find-store");

let root: ReturnType<typeof createRoot>;
let container: HTMLElement;
let host: ReturnType<typeof createPartHost>;
let environment: { host: ReturnType<typeof createPartHost> };
let current: boolean;
const initialFind = useSessionFindStore.getState();
beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  current = true;
  host = createPartHost(new Map(), () => current);
  environment = { host };
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  useSessionFindStore.setState(initialFind, true);
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  if (ownsDom) await GlobalRegistrator.unregister();
});

const render = (children: ReactNode) => act(async () => root.render(<PublicParts environment={environment}>{children}</PublicParts>));
const apply = (changes: ClientExports) => act(async () => host.commit(sessionLayoutPlan(changes)));
function button(label: string) {
  const node = [...container.querySelectorAll("button")].find(candidate => (candidate.getAttribute("aria-label") ?? candidate.textContent) === label);
  if (!node) throw new Error("Missing button " + label);
  return node;
}
function item(label: string) {
  const node = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(candidate => candidate.textContent?.includes(label));
  if (!node) throw new Error("Missing menu item " + label);
  return node;
}

test("mobile navigation keeps focus and the real sidebar toggle, count and dismissal on a composed action", async () => {
  const files = mock(() => {});
  const parent = mock(() => {});
  const signIn = mock(() => {});
  const mobile = (count: number) => (
    <SidebarProvider>
      <MobileChatNavigation />
      <ul><MobileChatActions fileCount={count} onFiles={files} onSignIn={signIn} onParent={parent} /></ul>
    </SidebarProvider>
  );
  await render(mobile(3));
  const sidebar = button("Open sidebar");
  expect(sidebar.getAttribute("aria-expanded")).toBe("false");
  sidebar.focus();
  let stale: (() => void) | undefined;
  await apply({ session: { navigation: {
    sidebar: { label: "Open chats" },
    actions: {
      label: "Menu",
      parent: { label: "Return" },
      files: {
        label: "Documents", icon: () => <span data-documents />,
        action: ({ invoke }) => { invoke(); invoke(); },
        after: [{ id: "record", render: ({ invoke }) => { stale = invoke; return null; } }],
      },
    },
  } } });
  expect(button("Open chats")).toBe(sidebar);
  expect(document.activeElement).toBe(sidebar);
  await act(async () => sidebar.click());
  expect(sidebar.getAttribute("aria-expanded")).toBe("true");
  await act(async () => button("Menu").click());
  expect(item("Return")).toBeDefined();
  expect(item("Documents (3)").querySelector("[data-documents]")).toBeTruthy();
  expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(3);
  expect(stale).toBeDefined();
  const oldFiles = stale;
  await render(mobile(0));
  expect(item("Documents").textContent).toBe("Documents");
  await act(async () => oldFiles?.());
  expect(files).not.toHaveBeenCalled();
  await act(async () => item("Documents").click());
  expect(files).toHaveBeenCalledTimes(1);
  expect(signIn).not.toHaveBeenCalled();
  expect(parent).not.toHaveBeenCalled();
  expect(sidebar.getAttribute("aria-expanded")).toBe("false");
  await apply({});
  expect(button("Open sidebar")).toBe(sidebar);
  await act(async () => button("Chat actions").click());
  expect(item("Files").textContent).toBe("Files");
  await act(async () => item("Back to parent chat").click());
  expect(parent).toHaveBeenCalledTimes(1);
});

test("a split pane keeps private names and disabled controls with the host through apply and restore", async () => {
  const close = mock(() => {});
  const expand = mock(() => {});
  const archive = mock(() => {});
  const pane = (disabled: boolean, layoutActive = true) => (
    <WorkbenchPaneHeader pane="secondary" session={{ sessionId: "private-session", title: "Private draft" }}
      workspaceTitle="Private workspace" showWorkspace focused parentSideChats layoutActive={layoutActive}
      onFocus={() => {}} onClose={close} onArchive={archive} closeDisabled={disabled} onExpand={disabled ? undefined : expand} />
  );
  await render(pane(false));
  const target = button("Close pane");
  target.focus();
  await apply({ session: { pane: {
    heading: { after: [{ id: "state", render: props => <output>{JSON.stringify(props)}</output> }] },
    close: { label: "Dismiss", icon: () => <span data-dismiss /> },
    expand: { label: "Show full" },
    archive: { label: "File away" },
  } } });
  expect(document.activeElement).toBe(target);
  expect(button("Dismiss").title).toBe("Dismiss");
  expect(target.querySelector("[data-dismiss]")).toBeTruthy();
  expect(JSON.parse(container.querySelector("output")?.textContent ?? "{}")).toEqual({ pane: "secondary", focused: true });
  expect(container.textContent).toContain("Private draft");
  expect(container.textContent).toContain("Private workspace");
  await render(pane(true));
  expect(button("Dismiss").disabled).toBe(true);
  expect(button("Show full").disabled).toBe(true);
  expect(host.samples("session.pane.close", 1)[0]?.disabled).toBe(true);
  await act(async () => { button("Dismiss").click(); button("Show full").click(); });
  expect(close).not.toHaveBeenCalled();
  expect(expand).not.toHaveBeenCalled();
  await render(pane(false, false));
  expect(button("Close pane")).toBe(target);
  expect(host.inactive("session.pane.close")).toBe(1);
  expect(container.querySelector("output")).toBeNull();
  await render(pane(false));
  await act(async () => { button("Dismiss").click(); button("Show full").click(); button("File away").click(); });
  expect(close).toHaveBeenCalledTimes(1);
  expect(expand).toHaveBeenCalledTimes(1);
  expect(archive).toHaveBeenCalledTimes(1);
  target.focus();
  await apply({});
  expect(button("Close pane")).toBe(target);
  expect(document.activeElement).toBe(target);
  expect(target.querySelector("[data-dismiss]")).toBeNull();
});

test("the title menu binds Find to the current pane and rejects stale session and app callbacks", async () => {
  const pane = (sessionId: string) => (
    <WorkbenchPaneHeader pane="secondary" session={{ sessionId, title: "Private chat" }} workspaceTitle="Private workspace"
      showWorkspace={false} focused actions={[]} canFind onFocus={() => {}} onClose={() => {}} />
  );
  const samples: string[][] = [];
  let latest: (() => void) | undefined;
  await render(pane("old-session"));
  await apply({ session: {
    pane: { menu: { icon: () => <span data-changed /> } },
    header: { menu: { find: {
      label: "Search here",
      after: [{ id: "track", render: props => { samples.push(Object.keys(props).sort()); latest = props.invoke; return null; } }],
    } } },
  } });
  const trigger = button("Private chat: Session menu");
  expect(trigger.querySelector("[data-changed]")).toBeTruthy();
  await act(async () => trigger.click());
  expect(item("Search here").textContent).toMatch(/⌘F|Ctrl\+F/);
  expect(samples.at(-1)).toEqual(["Icon", "invoke", "label", "main"]);
  expect(latest).toBeDefined();
  const stale = latest;
  await render(pane("current-session"));
  expect(latest).not.toBe(stale);
  await act(async () => stale?.());
  expect(useSessionFindStore.getState().open).toBe(false);
  current = false;
  await act(async () => latest?.());
  expect(useSessionFindStore.getState().open).toBe(false);
  current = true;
  await act(async () => item("Search here").click());
  expect(useSessionFindStore.getState().sessionId).toBe("current-session");
  await apply({});
  expect(trigger.querySelector("[data-changed]")).toBeNull();
  await act(async () => trigger.click());
  expect(item("Find in conversation")).toBeTruthy();
});

test("the host retains the session origin and connection signal when a glyph changes", async () => {
  const origin = (local: boolean) => <TooltipProvider><SessionHeaderOrigin local={local} connected={local} /></TooltipProvider>;
  await render(origin(true));
  expect(container.querySelector('[data-session-header-origin="local"] .lucide-laptop')).toBeTruthy();
  await apply({ session: { header: { origin: {
    icon: () => <span data-device />,
    after: [{ id: "status", render: ({ local, connected }) => <output>{String(local)} / {String(connected)}</output> }],
  } } } });
  expect(container.querySelector("output")?.textContent).toBe("true / true");
  await render(origin(false));
  expect(container.querySelector('[data-session-header-origin="remote"] [data-device]')).toBeTruthy();
  expect(container.querySelector("output")?.textContent).toBe("false / false");
  await apply({});
  expect(container.querySelector('[data-session-header-origin="remote"] .lucide-cloud')).toBeTruthy();
});
