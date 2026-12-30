/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { StrictMode, act } from "react";
import { compose, createPartHost, PublicParts } from "@openwork/ui/modules";
import type { Root } from "react-dom/client";
import type { FitAddon } from "@xterm/addon-fit";
import type { Terminal } from "@xterm/xterm";
import type { TerminalClientResponse } from "../src/react-app/domains/devices/computer-terminal-api";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
let createRoot: typeof import("react-dom/client").createRoot;
let xterm: typeof Terminal;
let fitAddon: typeof FitAddon;
let den: typeof import("../src/app/lib/den");
let api: typeof import("../src/react-app/domains/devices/computer-terminal-api").terminalApi;
let Viewer: typeof import("../src/react-app/domains/devices/computer-terminal-viewer").ComputerTerminalViewer;

const computerId = "computer";
const code = "a".repeat(32);
const connected = { attached: true, output: [] };
const detached = { attached: false, output: [] };

let root: Root;
let host: HTMLDivElement;
let terminal: Terminal;
let previousAct: unknown;
let originalObserver: typeof ResizeObserver;
const resize = new Map<Element, () => void>();

class TestResizeObserver implements ResizeObserver {
  private target?: Element;
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe(target: Element) {
    this.target = target;
    resize.set(target, () => this.callback([], this));
  }
  unobserve(target: Element) { resize.delete(target); }
  disconnect() { if (this.target) resize.delete(this.target); }
}

beforeAll(async () => {
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  ({ createRoot } = await import("react-dom/client"));
  ({ Terminal: xterm } = await import("@xterm/xterm"));
  ({ FitAddon: fitAddon } = await import("@xterm/addon-fit"));
  den = await import("../src/app/lib/den");
  ({ terminalApi: api } = await import("../src/react-app/domains/devices/computer-terminal-api"));
  ({ ComputerTerminalViewer: Viewer } = await import("../src/react-app/domains/devices/computer-terminal-viewer"));
});
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

beforeEach(() => {
  previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  originalObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = TestResizeObserver;
  jest.useFakeTimers();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  spyOn(xterm.prototype, "open").mockImplementation(function (this: Terminal) { terminal = this; });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  jest.useRealTimers();
  jest.restoreAllMocks();
  globalThis.ResizeObserver = originalObserver;
  resize.clear();
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
});

const button = (text: string) => [...document.body.querySelectorAll("button")].find((entry) => entry.textContent === text)!;
const advance = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });
const show = (onClose = () => {}) => act(async () => {
  root.render(<StrictMode><Viewer computerId={computerId} code={code} label="Workshop" onClose={onClose} /></StrictMode>);
});
const hide = () => act(async () => root.render(null));

test("opens once, serializes input and resize behind the poll, and advances the output cursor", async () => {
  const opened = Promise.withResolvers<TerminalClientResponse>();
  const polled = Promise.withResolvers<TerminalClientResponse>();
  const exchange = spyOn(api, "exchange").mockImplementation((request) => {
    if (request.action === "open") return opened.promise;
    if (!request.action) return polled.promise;
    return Promise.resolve(connected);
  });
  const dimensions = spyOn(fitAddon.prototype, "proposeDimensions").mockReturnValue({ cols: 800, rows: 4 });
  const write = spyOn(xterm.prototype, "write").mockImplementation(() => {});

  await show();
  expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain("Terminal on Workshop");
  expect(document.body.textContent).not.toContain(code);
  expect(button("End terminal").disabled).toBe(true);
  terminal.input("before open");
  expect(exchange.mock.calls.map(([request]) => request)).toEqual([
    { computerId, code, after: 0, action: "open", cols: 500, rows: 5 },
  ]);

  await act(async () => opened.resolve({ attached: true, output: [{ seq: 1, data: "prompt" }] }));
  expect(button("End terminal").disabled).toBe(false);
  await advance(199);
  expect(exchange).toHaveBeenCalledTimes(1);
  await advance(1);
  expect(exchange.mock.calls[1]?.[0]).toEqual({ computerId, code, after: 1 });

  const paste = "x".repeat(4_095) + "🙂";
  await act(async () => {
    terminal.input(paste);
    const viewport = [...resize.keys()].find((entry) => entry.getAttribute("dir") === "ltr")!;
    dimensions.mockReturnValue({ cols: 100, rows: 30 });
    resize.get(viewport)?.();
    dimensions.mockReturnValue({ cols: 120, rows: 50 });
    resize.get(viewport)?.();
  });
  expect(exchange).toHaveBeenCalledTimes(2);
  await act(async () => polled.resolve({
    attached: true,
    output: [{ seq: 1, data: "prompt" }, { seq: 2, data: "output" }],
  }));
  expect(write.mock.calls.map(([data]) => data)).toEqual(["prompt", "output"]);
  expect(exchange.mock.calls.slice(2).map(([request]) => request)).toEqual([
    { computerId, code, after: 2, action: "resize", cols: 120, rows: 50 },
    { computerId, code, after: 2, action: "input", data: paste.slice(0, 4_095) },
    { computerId, code, after: 2, action: "input", data: "🙂" },
  ]);
});

test("detaches after an in-flight open and before a replacement viewer reattaches", async () => {
  const opened = Promise.withResolvers<TerminalClientResponse>();
  const detaching = Promise.withResolvers<TerminalClientResponse>();
  const exchange = spyOn(api, "exchange")
    .mockResolvedValue(connected)
    .mockReturnValueOnce(opened.promise)
    .mockReturnValueOnce(detaching.promise);
  const write = spyOn(xterm.prototype, "write").mockImplementation(() => {});

  await show();
  const dispose = spyOn(terminal, "dispose");
  await hide();
  expect(dispose).toHaveBeenCalledTimes(1);
  await show();
  expect(exchange.mock.calls.map(([request]) => request.action)).toEqual(["open"]);
  await act(async () => opened.resolve({ attached: true, output: [{ seq: 1, data: "late output" }] }));
  expect(write).not.toHaveBeenCalled();
  expect(exchange.mock.calls.map(([request]) => request.action)).toEqual(["open", "detach"]);
  await act(async () => detaching.resolve(detached));
  expect(exchange.mock.calls.map(([request]) => request.action)).toEqual(["open", "detach", "open"]);
});

test("ending waits for the active poll, drops queued input, and closes the process explicitly", async () => {
  const polled = Promise.withResolvers<TerminalClientResponse>();
  const exchange = spyOn(api, "exchange").mockImplementation((request) => {
    if (!request.action) return polled.promise;
    return Promise.resolve(request.action === "close" ? detached : connected);
  });
  await show(() => root.render(null));
  await advance(200);
  await act(async () => {
    terminal.input("queued");
    button("End terminal").click();
  });
  expect(button("Detach").disabled).toBe(true);
  expect(exchange.mock.calls.map(([request]) => request.action)).toEqual(["open", undefined]);
  await act(async () => polled.resolve(connected));
  expect(exchange.mock.calls.map(([request]) => request.action)).toEqual(["open", undefined, "close"]);
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
});

test("a refused open stops without polling or showing a raw error", async () => {
  const exchange = spyOn(api, "exchange").mockRejectedValue(new den.DenApiError(403, "forbidden", code));
  await show();
  await advance(1_000);
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("current access code");
  expect(document.body.textContent).not.toContain(code);
  expect(button("End terminal").disabled).toBe(true);
  await hide();
  expect(exchange.mock.calls.map(([request]) => request.action)).toEqual(["open"]);
});

test("an ambiguous input isn't sent again; dismissing detaches the running process", async () => {
  const exchange = spyOn(api, "exchange").mockImplementation((request) => {
    if (request.action === "input") return Promise.reject(new TypeError("Transport failed"));
    return Promise.resolve(connected);
  });
  await show(() => root.render(null));
  await act(async () => terminal.input("entered once"));
  await advance(1_000);
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("check what ran");
  expect(exchange.mock.calls.map(([request]) => request.action)).toEqual(["open", "input"]);
  await act(async () => button("Detach").click());
  expect(exchange.mock.calls.map(([request]) => request.action)).toEqual(["open", "input", "detach"]);
});

test("a viewer stops sending requests if its Den session changes", async () => {
  const exchange = spyOn(api, "exchange").mockResolvedValue(connected);
  const current = spyOn(den, "isDenSessionSnapshotCurrent").mockReturnValue(true);
  await show();
  current.mockReturnValue(false);
  await advance(200);
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("Terminal disconnected");
  await hide();
  expect(exchange.mock.calls.map(([request]) => request.action)).toEqual(["open"]);
});

test("adding and restoring terminal notes keeps the connection, credentials and native controls in the host", async () => {
  const exchange = spyOn(api, "exchange").mockResolvedValue(connected);
  const observed: object[] = [];
  const app = { id: "workshop", version: "1", name: "Office" };
  function observe(props: object) {
    observed.push(props);
    return null;
  }
  const { parts, report } = compose({ ...app, sources: [{ ...app, entry: "ui.tsx", digest: "v1", files: [], permissions: [],
    features: { notes: { ui: { settings: { devices: { terminals: { viewer: {
      after: [{ id: "viewer", render: observe }],
      status: { after: [{ id: "note", render: props => { observed.push(props); return <span>Session policy</span>; } }] },
      end: { before: [{ id: "end", render: observe }] },
      detach: { before: [{ id: "detach", render: observe }] },
    } } } } } } },
  }] }, { app, workspaceId: "sample", recording: false });
  const viewer = createPartHost(parts);
  await act(async () => root.render(<StrictMode>
    <PublicParts environment={{ host: viewer }} plan={parts}>
      <Viewer computerId={computerId} code={code} label="Private machine" onClose={() => root.render(null)} />
    </PublicParts>
  </StrictMode>));
  expect(document.body.textContent).toContain("Session policy");
  expect(observed).toContainEqual({ disabled: true });
  expect(observed).toContainEqual({ disabled: false });
  expect(observed.every(props => Object.keys(props).every(key => key === "disabled"))).toBe(true);
  expect(JSON.stringify([observed, report])).not.toContain(code);
  expect(JSON.stringify([observed, report])).not.toContain("Private machine");
  const end = button("End terminal");
  const current = terminal;
  await act(async () => viewer.commit(new Map()));
  expect(document.body.textContent).not.toContain("Session policy");
  expect(terminal).toBe(current);
  expect(button("End terminal")).toBe(end);
  expect(button("Detach").getAttribute("aria-keyshortcuts")).toBe("Control+]");
  await act(async () => button("Detach").click());
  expect(exchange.mock.calls.map(([request]) => request.action)).toEqual(["open", "detach"]);
});
