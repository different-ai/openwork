import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { StrictMode, act, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { compose, createPartHost, PublicPart, PublicParts, useFloatingSurface, useModuleServices, usePartRef, usePrimitives, type ComponentServices, type UI } from "@openwork/ui/modules";
import { inspectPresentation } from "../src/react-app/kernel/modules/presentation";
import { MemberLink } from "@openwork/ui/modules";

const needsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
const priorAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
beforeAll(() => {
  if (needsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", priorAct);
  if (needsDom) await GlobalRegistrator.unregister();
});

test("member link labels restore independently without losing the private copy fallback", async () => {
  const app = { id: "desk", version: "4", name: "Office" };
  const plan = (copy: boolean) => compose({ ...app, sources: [{ ...app, entry: "ui.tsx", digest: "v4", files: [], permissions: [], features: {
    layout: { ui: { app: { extensions: { memberLink: {
      ...(copy && { copy: { label: "Share address" } }), open: { label: "Reopen" }, manual: { label: "Select address" },
    } } } } },
  } }] }, { app, workspaceId: "a", recording: false }).parts;
  const el = document.createElement("div");
  const root = createRoot(el);
  const host = createPartHost();
  const environment = { host };
  const previous = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const url = "https://example.test/session?openwork-item=private";
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => { throw new Error("Copy blocked"); } } });
  try {
    await act(async () => root.render(<PublicParts environment={environment}>
      <MemberLink label="Copy note link" Button={props => <button onClick={props.onClick}>{props.children}</button>}
        items={{ target: null, url: async () => url, open() {} }} target={() => ({ workspaceId: "a" })} />
    </PublicParts>));
    expect(el.textContent).toBe("Copy link");
    await act(async () => host.commit(plan(true)));
    expect(el.textContent).toBe("Share address");
    await act(async () => { el.querySelector("button")?.click(); });
    expect(el.querySelector("input")?.getAttribute("aria-label")).toBe("Select address");
    expect(el.querySelector("input")?.value).toBe(url);
    await act(async () => host.commit(plan(false)));
    expect(el.querySelector("button")?.textContent).toBe("Copy link");
    expect(el.querySelector("a")?.textContent).toBe("Reopen");
    await act(async () => host.commit(new Map()));
    expect(el.querySelector("a")?.textContent).toBe("Open member link");
    expect(el.querySelector("input")?.value).toBe(url);
  } finally {
    await act(async () => root.unmount());
    if (previous) Object.defineProperty(navigator, "clipboard", previous);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

const path = "sidebar.viewSwitch";
type Change = NonNullable<NonNullable<UI["sidebar"]>["viewSwitch"]>;
function example(change: Change) {
  const app = { id: "desk", version: "4", name: "Office" };
  return compose({ ...app, sources: [{ ...app, entry: "ui.tsx", digest: "v4", files: [], permissions: [], features: {
    layout: { ui: { sidebar: { viewSwitch: change } } },
  } }] }, { app, workspaceId: "a", recording: false });
}
function Navigation({ active = true }) {
  return <PublicPart path="sidebar.viewSwitch" active={active} required={["workspaces", "feed"]}
    value={{ label: "Sections", view: "workspaces", slots: { workspaces: <input defaultValue="Draft" />, feed: <span>Feed</span> } }}>
    {({ slots, label }) => <nav aria-label={label}>{slots.workspaces}{slots.feed}</nav>}
  </PublicPart>;
}
function setup(change: Change) {
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const initial = example(change);
  const host = createPartHost(initial.parts);
  const environment = { host };
  const inspect = () => {
    const part = initial.parts.get(path);
    if (!part) throw new Error("Missing path");
    return inspectPresentation(part.node, host);
  };
  const draw = async (children: ReactNode = <Navigation />) => {
    await act(async () => root.render(<StrictMode><PublicParts environment={environment} plan={initial.parts}>
      {children}
    </PublicParts></StrictMode>));
  };
  const close = async () => {
    await act(async () => root.unmount());
    expect(host.errors(path)).toBe(0);
    expect(host.count(path)).toBe(0);
    expect(host.inactive(path)).toBe(0);
    el.remove();
  };
  return { el, host, inspect, draw, close };
}

test("a valid headless layout can rearrange required children and retain state across extra contributions", async () => {
  const change: Change = { render: ({ slots }) => <main>{slots.feed}{slots.workspaces}</main> };
  const { el, host, inspect, draw, close } = setup(change);
  try {
    await draw();
    const field = el.querySelector("main > span + input");
    if (!(field instanceof HTMLInputElement)) throw new Error("Expected reordered slots");
    field.value = "keep";
    field.focus();
    await act(async () => host.commit(example({ ...change,
      before: [{ id: "hint", render: props => "slots" in props ? "duplicated" : "hint" }],
    }).parts));
    expect(el.textContent).toBe("hintFeed");
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("keep");
    expect(inspect()).toMatchObject({ instances: 1, mounted: true, owner: "desk/layout" });
    expect(host.errors(path)).toBe(0);
  } finally { await close(); }
});

test("missing or duplicate required children, including an empty wrapper, fall back and can be restored", async () => {
  const broken: Change[] = [
    { render: () => null },
    { render: ({ slots }) => slots.workspaces },
    { render: ({ native }) => <>{native}{native}</> },
    { wrap: () => null },
  ];
  for (const change of broken) {
    const { el, host, inspect, draw, close } = setup(change);
    try {
      await draw();
      expect(el.querySelectorAll("input")).toHaveLength(1);
      expect(el.querySelector("nav")?.textContent).toBe("Feed");
      expect(inspect()).toMatchObject({ failures: 1, effective: "fallback" });
      await act(async () => host.commit(new Map()));
      expect(host.errors(path)).toBe(0);
      expect(el.querySelector("nav")?.textContent).toBe("Feed");
    } finally { await close(); }
  }
});

test("a child removed by a renderer-only state update restores the native layout", async () => {
  const { el, inspect, draw, close } = setup({ render: function Dynamic({ native }) {
    const [hide, setHide] = useState(false);
    return hide ? null : <section onClick={() => setHide(true)}>{native}</section>;
  } });
  try {
    await draw();
    expect(el.querySelector("section")).toBeTruthy();
    await act(async () => { el.querySelector("section")?.click(); });
    expect(el.querySelector("section")).toBeNull();
    expect(el.querySelector("nav")?.textContent).toBe("Feed");
    expect(inspect().failures).toBe(1);
  } finally { await close(); }
});

test("a host-only mode suppresses additions and reports mixed native and active instances", async () => {
  const { el, inspect, draw, close } = setup({ label: "Team", after: [{ id: "extra", render: () => "Extra" }] });
  try {
    await draw(<><Navigation /><Navigation active={false} /></>);
    expect(el.textContent).toBe("FeedExtraFeed");
    expect(inspect()).toMatchObject({ nativeInstances: 1, instances: 2, effective: "mixed" });
    await draw(<Navigation active={false} />);
    expect(el.textContent).toBe("Feed");
    expect(el.querySelector("nav")?.getAttribute("aria-label")).toBe("Sections");
    expect(inspect()).toMatchObject({ nativeInstances: 1, instances: 1, effective: "native" });
  } finally { await close(); }
});

test("a released or unmounted public callback cannot invoke the host", async () => {
  let saved: (() => void) | undefined;
  let pressed = 0;
  const fire = () => { pressed++; };
  const { draw, close } = setup({ feed: {
    action: host => { host.invoke(); host.invoke(); },
    render: ({ invoke }) => { saved = invoke; return null; },
  } });
  const button = (active: boolean) => <PublicPart path="sidebar.viewSwitch.feed" active={active}
    value={{ label: "Feed", selected: false, invoke: fire }}>
    {({ invoke }) => <button onClick={invoke} />}
  </PublicPart>;
  try {
    await draw(button(true));
    saved?.();
    expect(pressed).toBe(1);
    await draw(button(false));
    saved?.();
    expect(pressed).toBe(1);
    await draw(button(true));
    saved?.();
    expect(pressed).toBe(2);
  } finally { await close(); }
  saved?.();
  expect(pressed).toBe(2);
});

test("deep additions inherit the host primitives and only the approved source binding until unmount", async () => {
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el);
  const scopes: string[] = [];
  const requests: AbortSignal[] = [];
  const pending = Promise.withResolvers<string>();
  let current = true;
  const host = createPartHost(undefined, () => current, undefined, source => {
    scopes.push(source);
    return {
      async discover() { return ["notes.read"]; },
      async call(name, _, signal) {
        if (name !== "notes.read" || !signal) throw new Error("Not allowed.");
        requests.push(signal);
        return pending.promise;
      },
    };
  });
  const ports: ComponentServices[] = [];
  const received: object[] = [];
  const initial = example({ after: [{ id: "binding", render: function Meter(props) {
    const { Button, Badge } = usePrimitives();
    ports.push(useModuleServices());
    received.push(props);
    return <Badge><Button label="Notes" onClick={() => {}}>Show</Button></Badge>;
  } }] });
  const value = {
    view: "workspaces" as const, label: "Switch", secret: "host-only", slots: { workspaces: <input />, feed: <span /> },
  };
  try {
    await act(async () => root.render(<PublicParts environment={{ host, primitives: {
      Button: ({ children, label }) => <button aria-label={label}>{children}</button>,
      Badge: ({ children }) => <mark>{children}</mark>,
    } }} plan={initial.parts}>
      <PublicPart path="sidebar.viewSwitch" value={value}>Native</PublicPart>
    </PublicParts>));
    expect(el.querySelector("mark > button")?.textContent).toBe("Show");
    expect(received.at(-1)).toEqual({ view: "workspaces", label: "Switch" });
    const port = ports.at(-1);
    if (!port) throw new Error("Missing scope");
    expect(await port.discover()).toEqual(["notes.read"]);
    await expect(port.call("unlisted")).rejects.toThrow("Not allowed");
    const late = port.call("notes.read");
    expect(scopes).toEqual(["desk", "desk", "desk"]);
    current = false;
    await expect(port.discover()).rejects.toThrow("no longer active");
    current = true;
    await act(async () => host.commit(new Map()));
    expect(el.querySelector("mark")).toBeNull();
    expect(requests[0].aborted).toBe(true);
    pending.resolve("obsolete");
    await expect(late).rejects.toThrow();
    await expect(port.discover()).rejects.toThrow("no longer active");
    expect(scopes).toHaveLength(3);
  } finally {
    await act(async () => root.unmount());
    el.remove();
  }
});

test("the public inspector bounds repeated observations and ignores undeclared values", async () => {
  const { draw, inspect, close } = setup({ label: "Navigation" });
  try {
    await draw(<>{Array.from({ length: 48 }, (_, index) => <Navigation key={index} active={index % 2 !== 0} />)}</>);
    const result = inspect();
    expect(result).toMatchObject({ instances: 48, nativeInstances: 24, truncated: true, visibility: "unknown" });
    expect(result.observations).toHaveLength(32);
    expect(new Set(result.observations?.map(row => row.id)).size).toBe(32);
    expect(JSON.stringify(result)).not.toContain("Draft");
  } finally { await close(); }
});

test("inspect direct DOM surfaces and opted-in primitives without replacing refs or serializing contents", async () => {
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const initial = example({ label: "Sections" });
  const host = createPartHost(initial.parts);
  const called: (HTMLElement | null)[] = [];
  const part = initial.parts.get(path);
  if (!part) throw new Error("Missing path");
  const inspect = () => inspectPresentation(part.node, host);
  const panel = (child: ReactNode) => (
    <PublicPart path="sidebar.viewSwitch" value={{
      label: "Sections", view: "workspaces", slots: { workspaces: null, feed: null },
    }}>{child}</PublicPart>
  );
  function Surface(props: React.ComponentProps<"nav">) {
    return <nav {...props} />;
  }
  const environment = { host, observedElements: new Set<unknown>([Surface]) };
  const draw = async (child: ReactNode) => {
    await act(async () => root.render(<PublicParts environment={environment} plan={initial.parts}>{child}</PublicParts>));
  };
  try {
    await draw(<>
      {panel(<button hidden>private action</button>)}
      {panel(<Surface>private navigation</Surface>)}
      {panel(<span ref={node => { called.push(node); }}>private accessible label</span>)}
    </>);
    const nav = el.querySelector("nav");
    if (!nav) throw new Error("Missing surface");
    Object.defineProperty(nav, "getClientRects", { value: () => [{}] });
    const shown = inspect();
    expect(shown).toMatchObject({ instances: 3, visible: true, visibility: "visible" });
    expect(shown.observations?.map(item => item.visibility)).toEqual(["hidden", "visible", undefined]);
    expect(shown.observations?.map(item => item.documentOrder)).toEqual([0, 1, undefined]);
    el.querySelector("button")?.before(nav);
    expect(inspect().observations?.map(item => item.documentOrder)).toEqual([1, 0, undefined]);
    expect(called).toEqual([el.querySelector("span")]);
    expect(JSON.stringify([shown, host.samples(path, 10)])).not.toMatch(/private|current|innerHTML/);
    nav.hidden = true;
    expect(inspect().visibility).toBe("unknown");
    await draw(panel(<div hidden>private detail</div>));
    expect(called).toEqual([expect.anything(), null]);
    expect(inspect()).toMatchObject({ mounted: true, visibility: "hidden" });
    await draw(panel(<>No element here</>));
    expect(inspect().visibility).toBe("unknown");
  } finally {
    await act(async () => root.unmount());
    expect(host.samples(path, 10)).toEqual([]);
    el.remove();
  }
});

test("custom renderers, wrappers and siblings may mark an element without publishing its contents", async () => {
  const change: Change = {
    render: function Panel({ native }) {
      return <main ref={usePartRef()} aria-label="Private panel">{native}</main>;
    },
    wrap: function Frame({ children }) {
      return <section ref={usePartRef()}>{children}</section>;
    },
    after: [{ id: "info", render: function Note() {
      return <aside ref={usePartRef()}>Private value</aside>;
    } }],
  };
  const { el, inspect, draw, host, close } = setup(change);
  try {
    await draw();
    for (const tag of ["section", "main", "aside"]) {
      const element = el.querySelector(tag);
      if (!element) throw new Error("Missing " + tag);
      Object.defineProperty(element, "getClientRects", { value: () => [{}] });
    }
    const current = inspect();
    const frame = current.children.find(node => node.props.position === "wrap");
    const note = current.children.find(node => node.props.position === "after");
    expect(current.visibility).toBe("visible");
    expect(frame?.visibility).toBe("visible");
    expect(note?.visibility).toBe("visible");
    expect([frame, current, note].map(node => node?.observations?.[0]?.documentOrder)).toEqual([0, 1, 2]);
    expect(JSON.stringify(current)).not.toMatch(/Private|Draft|innerHTML|renderer|current/);
    el.querySelector("main")?.setAttribute("hidden", "");
    expect(inspect().visibility).toBe("hidden");
    expect(inspect().children.find(node => node.props.position === "after")?.visibility).toBe("visible");
    await act(async () => host.commit(new Map()));
    expect(el.querySelector("main")).toBeNull();
    expect(inspect().visibility).toBe("unknown");
    expect(host.samples(note?.id ?? "", 3)).toEqual([]);
    expect(host.samples(frame?.id ?? "", 3)).toEqual([]);
  } finally { await close(); }
});

test("report the original finite appearance per instance and keep dynamic values private", async () => {
  const { host, draw, close } = setup({});
  const data = { bubbles: false, children: "private draft", provider: "internal service" };
  try {
    await draw(<>
      <PublicPart path="chat.reply.prose" value={data}>{() => null}</PublicPart>
      <PublicPart path="chat.reply.prose" value={{ bubbles: true }}>{() => null}</PublicPart>
      <PublicPart path="tools.group" value={{ results: "all" }}>{() => null}</PublicPart>
      <PublicPart path="settings.providers.row.tile"
        value={{ providerId: "private id", connectionId: "private connection", scope: "device", synthetic: false, compact: false }}>
        {() => null}
      </PublicPart>
      <PublicPart path="settings.providers.heading" value={{ label: "private label" }}>{() => null}</PublicPart>
    </>);
    const observations = (id: string) => host.samples(id, 8).map(row => row.nativeProps);
    expect(observations("chat.reply.prose")).toEqual([{ bubbles: false }, { bubbles: true }]);
    expect(observations("tools.group")).toEqual([{ results: "all" }]);
    expect(observations("settings.providers.row.tile")).toEqual([{ compact: false }]);
    expect(observations("settings.providers.heading")).toEqual([undefined]);
    await draw(<PublicPart path="tools.group" value={{ results: "hideSuccessfulReads" }}>{() => null}</PublicPart>);
    expect(observations("tools.group")).toEqual([{ results: "hideSuccessfulReads" }]);
    expect(host.samples("chat.reply.prose", 1)).toEqual([]);
  } finally { await close(); }
});


test("the host chooses whether to float a view and releases it on unmount", async () => {
  const element = document.createElement("div");
  const root = createRoot(element);
  const target = document.createElement("div");
  const panels: ReturnType<typeof useFloatingSurface>[] = [];
  const closed: (() => void)[] = [];
  const options = { title: "Progress", width: 360, height: 140 };
  let released = 0;
  function Control() {
    const panel = useFloatingSurface();
    panels.push(panel);
    return <span>{panel.container ? "Floating" : "Inline"}</span>;
  }
  function latest() {
    const panel = panels.at(-1);
    if (!panel) throw new Error("Missing controls");
    return panel;
  }
  await act(async () => root.render(<Control />));
  expect(latest().supported).toBe(false);
  expect(latest().open(options)).toBe(false);
  await act(async () => root.render(<PublicParts environment={{ host: createPartHost(), primitives: {
    Button: () => null, Badge: () => null,
    openSurface(size, onClosed) {
      expect(size).toEqual(options);
      closed.push(onClosed);
      return { container: target, close() { released++; } };
    },
  } }}><Control /></PublicParts>));
  const panel = latest();
  expect(panel.supported).toBe(true);
  await act(async () => { panel.open(options); panel.open(options); });
  expect(closed).toHaveLength(1);
  expect(element.textContent).toBe("Floating");
  expect(latest().container === target).toBe(true);
  await act(async () => closed[0]());
  expect(element.textContent).toBe("Inline");
  await act(async () => { panel.open(options); closed[0](); });
  expect(element.textContent).toBe("Floating");
  await act(async () => { panel.close(); panel.close(); });
  expect(released).toBe(1);
  await act(async () => { panel.open(options); });
  await act(async () => root.unmount());
  expect(released).toBe(2);
  expect(panel.open(options)).toBe(false);
});
