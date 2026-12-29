import { interceptRequests } from "./composition-fetch";
import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { join } from "node:path";
import { review } from "../../../packages/module-host/source/build.mjs";
import { componentServices } from "../../../packages/ui/src/react/modules/component-scope";
import type { ActionButtonProps, Release } from "@openwork/ui/modules";

const { client } = await review(join(import.meta.dir, "../../../examples/modules/composition/deployment.json"));
const code = client.replace(/from "(react(?:\/jsx-runtime)?)"/g, (_: string, peer: string) =>
  "from " + JSON.stringify(import.meta.resolve(peer)));
const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
const { default: load } = await import(url);
const release: Release = await load();
URL.revokeObjectURL(url);

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { compose } = await import("@openwork/ui/modules");
const { readOpenworkServerSettings, writeOpenworkServerSettings } = await import("../src/app/lib/openwork-server");
const { bindServices } = await import("../src/react-app/kernel/modules/services");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

function Button({ label, onClick, disabled, children }: ActionButtonProps) {
  return <button type="button" aria-label={label} disabled={disabled} onClick={onClick}>{children}</button>;
}

test.each(["field", "office"])("%s uses one intent through a double click, unavailable receipt and manual retry", async id => {
  const app = release.apps.find(candidate => candidate.id === id);
  if (!app) throw new Error("Missing reviewed app");
  const state = { app, workspaceId: "test", recording: false };
  const page = compose(app, state).pages.find(item => item.node.owner.startsWith(id + "/"));
  if (!page) throw new Error("Missing reviewed visits page");
  const Visits = page.item.render;
  const lifetime = new AbortController();
  const session = () => lifetime.signal;
  const digest = "a".repeat(64);
  const services = bindServices(digest, () => true, session);
  const scoped = componentServices(() => true, source => ({
    discover: async () => [],
    call: (...args) => services.call(source, ...args),
  }), session, page.node.owner);
  const previous = readOpenworkServerSettings();
  writeOpenworkServerSettings({ urlOverride: "http://127.0.0.1:8787", hostToken: "fixture-host" });
  const field = id === "field";
  const operation = field ? "sales.log@1" : "sales.approve@1";
  const requests: { source: string; requestId: string; operation: string; input: { receipt?: unknown } }[] = [];
  const record = { key: "one", revision: 1, value: {
    customer: "Sample", outcome: "Follow up", note: "", created: 1, status: "Submitted",
  } };
  let committed = false;
  const transport = interceptRequests(async (url, init) => {
    const request = new Request(url, init);
    expect(request.url).toBe("http://127.0.0.1:8787/modules/services/" + digest);
    expect(request.headers.get("x-openwork-host-token")).toBe("fixture-host");
    const body = await request.json();
    requests.push(body);
    if (body.operation === operation) {
      committed = field || requests.length > 3;
      if (requests.length === 2) return new Response(null, { status: 502 });
      return Response.json(record);
    }
    if (requests.length === 3) return new Response(null, { status: 502 });
    return Response.json({
      member: "member", reviewer: !field, confirmed: committed,
      rows: field ? committed ? [record] : [] : [
        committed ? { ...record, revision: 2, value: { ...record.value, status: "Approved" } } : record,
      ],
    });
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  function button(label: string) {
    const selected = Array.from(container.querySelectorAll("button")).find(item => item.textContent === label);
    if (!selected) throw new Error("Missing " + label);
    return selected;
  }
  try {
    await act(async () => { root.render(<Visits {...state} {...scoped} Button={Button} close={() => {}} reportRecording={() => {}} />); });
    const customer = container.querySelector<HTMLInputElement>('input[name="customer"]');
    if (customer) customer.value = "Sample";
    const write = button(field ? "Save visit" : "Approve visit");
    await act(async () => { write.click(); write.click(); });
    expect(write.disabled).toBe(true);
    if (field) expect(customer?.value).toBe("Sample");
    const retry = button(field ? "Retry save" : "Retry approval");
    await act(async () => { retry.click(); });
    const board = "sales.board@1";
    expect(requests.map(item => item.operation)).toEqual(field
      ? [board, operation, board, board]
      : [board, operation, board, board, operation, board]);
    const intent = requests[1];
    expect(intent.requestId).toMatch(/^[a-f0-9-]{36}$/);
    for (const request of requests.slice(1)) {
      expect(request.source).toBe(id);
      expect(request.requestId).toBe(intent.requestId);
      if (request.operation === board) expect(request.input.receipt).toEqual({ operation, input: intent.input });
      else expect(request.input).toEqual(intent.input);
    }
    expect(container.querySelector("[role=alert]")).toBeNull();
    expect(container.textContent).toContain(field ? "Submitted" : "Approved");
    if (field) expect(customer?.value).toBe("");
    lifetime.abort();
    await expect(scoped.call(operation, intent.input, undefined, intent.requestId)).rejects.toThrow();
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
    transport.mockRestore();
    writeOpenworkServerSettings(previous);
  }
});
