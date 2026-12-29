import { expect, mock, test } from "bun:test";

import type { ModuleAction, ModuleView } from "@openwork/types/modules";
import { performAction } from "../src/react-app/kernel/modules/actions";

function setup(action: ModuleAction, permissions: ModuleView["permissions"] = [], hosting?: ModuleView["hosting"]) {
  const module: ModuleView = {
    id: "writing-desk",
    name: "Writing Desk",
    version: "1.0.0",
    reason: "Help with writing",
    hosting: hosting ?? (action.kind === "run" ? "sandbox" : "client"),
    permissions,
    actions: [action],
  };
  let current = true;
  const host = {
    draft: "Unsent composer text",
    insert: mock((_text: string) => {}),
    send: mock(async (_text: string) => {}),
    run: mock(async (_module: string, _action: string, _text?: string) => "Module result"),
    setLayout: mock((_layout: "grid" | "list", _moduleId: string) => {}),
    confirm: mock(async (_message: string) => true),
    current: () => current,
  };
  return { module, host, invalidate: () => { current = false; } };
}

const insert: ModuleAction = { id: "snippet", title: "Snippet", kind: "insert", text: "  New text\n" };
const send: ModuleAction = { id: "send", title: "Send", kind: "send", input: "text" };
const run: ModuleAction = { id: "summarize", title: "Summarize", kind: "run" };
const layout: ModuleAction = { id: "list", title: "List", kind: "layout", layout: "list" };

test("inserts only the installed snippet, preserving formatting and leaving draft handling to the host", async () => {
  const { module, host } = setup(insert, ["composer.insert"]);
  await performAction(module, { ...insert, text: "Untrusted replacement" }, host, "Ignored override");
  expect(host.insert.mock.calls).toEqual([["  New text\n"]]);
  expect(host.confirm).not.toHaveBeenCalled();
  expect(host.send).not.toHaveBeenCalled();
});

test("uses only the declared input mode for text, none, and omitted run input", async () => {
  const textRun: ModuleAction = { ...run, input: "text" };
  const { module, host } = setup(textRun);
  await expect(performAction(module, textRun, host)).rejects.toThrow("needs text");
  expect(host.run).not.toHaveBeenCalled();
  await expect(performAction(module, textRun, host, "  Supplied text\n")).resolves.toBe("Module result");
  const noneRun: ModuleAction = { ...run, input: "none" };
  await performAction({ ...module, actions: [noneRun] }, noneRun, host, "Do not use");
  await performAction({ ...module, actions: [run] }, run, host, "Do not use either");
  expect(host.run.mock.calls).toEqual([
    [module.id, run.id, "  Supplied text\n"],
    [module.id, run.id, undefined],
    [module.id, run.id, undefined],
  ]);
  expect(host.confirm).not.toHaveBeenCalled();
  expect(host.insert).not.toHaveBeenCalled();
});

test("requires the relevant permission before confirmation or effects", async () => {
  const cases = [
    [insert, "composer.insert"],
    [send, "composer.send"],
    [layout, "artifacts.style"],
    [{ ...run, input: "draft" }, "composer.read"],
    [{ ...run, input: "draft", result: "insert" }, "composer.insert"],
  ] as const;
  for (const [action, permission] of cases) {
    const { module, host } = setup(action);
    await expect(performAction(module, action, host, "Input")).rejects.toThrow(permission);
    expect(host.confirm).not.toHaveBeenCalled();
    expect(host.send).not.toHaveBeenCalled();
    expect(host.run).not.toHaveBeenCalled();
    expect(host.insert).not.toHaveBeenCalled();
    expect(host.setLayout).not.toHaveBeenCalled();
  }
});

test("remote runs need connections permission; client-only modules cannot run", async () => {
  const remote = setup(run, [], "remote");
  await expect(performAction(remote.module, run, remote.host)).rejects.toThrow("connections.call");
  expect(remote.host.run).not.toHaveBeenCalled();
  const client = setup(run, [], "client");
  await expect(performAction(client.module, run, client.host)).rejects.toThrow("run host");
  expect(client.host.run).not.toHaveBeenCalled();
});

test("requires a host insert callback before running an action that inserts its result", async () => {
  const action: ModuleAction = { ...run, input: "draft", result: "insert" };
  const { module, host } = setup(action, ["composer.insert"]);
  await expect(performAction(module, action, { ...host, insert: undefined })).rejects.toThrow("cannot be inserted");
  expect(host.confirm).not.toHaveBeenCalled();
  expect(host.run).not.toHaveBeenCalled();
});

test("reviews the exact draft before disclosing it and inserts only the approved run result", async () => {
  const action: ModuleAction = { ...run, input: "draft", result: "insert" };
  const { module, host } = setup(action, ["composer.insert", "composer.read"]);
  host.confirm.mockImplementationOnce(async (message) => {
    expect(message).toContain(module.name);
    expect(message).toContain("OpenWork module service");
    expect(message).toContain(host.draft);
    expect(host.run).not.toHaveBeenCalled();
    return true;
  });
  await expect(performAction(module, action, host, "Do not use")).resolves.toBe("Module result");
  expect(host.run.mock.calls).toEqual([[module.id, action.id, host.draft]]);
  expect(host.insert.mock.calls).toEqual([["Module result"]]);
  expect(host.send).not.toHaveBeenCalled();
});

test("declining a draft disclosure leaves the run host untouched", async () => {
  const action: ModuleAction = { ...run, input: "draft" };
  const { module, host } = setup(action, ["composer.read"]);
  host.confirm.mockResolvedValueOnce(false);
  await expect(performAction(module, action, host)).rejects.toThrow("not shared");
  expect(host.run).not.toHaveBeenCalled();
});

test("sends the exact reviewed message only after approval", async () => {
  const { module, host } = setup(send, ["composer.send"]);
  const text = "  Exact message\n";
  host.confirm.mockResolvedValueOnce(false);
  await expect(performAction(module, send, host, text)).rejects.toThrow("not sent");
  expect(host.send).not.toHaveBeenCalled();
  host.confirm.mockImplementationOnce(async (message) => {
    expect(message).toContain("this chat’s assistant");
    expect(message.endsWith(text)).toBe(true);
    expect(host.send).not.toHaveBeenCalled();
    return true;
  });
  await performAction(module, send, host, text);
  expect(host.send.mock.calls).toEqual([[text]]);
  expect(host.insert).not.toHaveBeenCalled();
});

test("sending a draft requires both permissions and sends only the draft shown for review", async () => {
  const action: ModuleAction = { ...send, input: "draft" };
  const { module, host } = setup(action, ["composer.send"]);
  await expect(performAction(module, action, host)).rejects.toThrow("composer.read");
  expect(host.confirm).not.toHaveBeenCalled();
  host.confirm.mockImplementationOnce(async (message) => {
    expect(message.endsWith(host.draft)).toBe(true);
    return true;
  });
  await performAction({ ...module, permissions: ["composer.send", "composer.read"] }, action, host, "Ignored input");
  expect(host.send.mock.calls).toEqual([[host.draft]]);
});

test("changes an allowed layout for the invoking module without confirmation", async () => {
  const { module, host } = setup(layout, ["artifacts.style"]);
  await performAction(module, layout, host);
  expect(host.setLayout.mock.calls).toEqual([["list", module.id]]);
  expect(host.confirm).not.toHaveBeenCalled();
});

test("rejects unregistered actions and stale hosts before local effects", async () => {
  const { module, host, invalidate } = setup(insert, ["composer.insert"]);
  await expect(performAction(module, { ...insert, id: "other" }, host)).rejects.toThrow("does not offer");
  invalidate();
  await expect(performAction(module, insert, host)).rejects.toThrow("no longer available");
  expect(host.insert).not.toHaveBeenCalled();
});

test("approval does not authorize a draft disclosure or send in a changed context", async () => {
  for (const action of [{ ...run, input: "draft" }, send] as const) {
    const { module, host, invalidate } = setup(action, ["composer.read", "composer.send"]);
    host.confirm.mockImplementationOnce(async () => {
      invalidate();
      return true;
    });
    await expect(performAction(module, action, host, "Supplied text")).rejects.toThrow("no longer available");
    expect(host.run).not.toHaveBeenCalled();
    expect(host.send).not.toHaveBeenCalled();
  }
});

test("does not return or insert a run result after the context changes", async () => {
  const action: ModuleAction = { ...run, result: "insert" };
  const { module, host, invalidate } = setup(action, ["composer.insert"]);
  const result = Promise.withResolvers<string>();
  host.run.mockReturnValueOnce(result.promise);
  const pending = performAction(module, action, host);
  expect(host.run).toHaveBeenCalledTimes(1);
  invalidate();
  result.resolve("Stale module result");
  await expect(pending).rejects.toThrow("no longer available");
  expect(host.insert).not.toHaveBeenCalled();
});

test("does not report send completion into a changed context", async () => {
  const { module, host, invalidate } = setup(send, ["composer.send"]);
  host.send.mockImplementationOnce(async () => invalidate());
  await expect(performAction(module, send, host, "Message")).rejects.toThrow("no longer available");
  expect(host.send).toHaveBeenCalledTimes(1);
});
