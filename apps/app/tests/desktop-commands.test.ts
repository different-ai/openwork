import { expect, test } from "bun:test";
import { commandRunner, createDesktopCommands, createGlobalShortcuts } from "../src/react-app/kernel/desktop-commands";
import { defineExtension } from "../src/react-app/kernel/mods/kit";

const command = {
  version: 1, extensionId: "studio", action: "check", label: "Check studio hours",
  args: () => ({ location: "west" }),
  message: ({ open }: Readonly<Record<string, unknown>>) => open ? "Open" : "Closed",
} as const;
const mod = defineExtension({ version: 1, id: "studio", contributes: { "desktop.command": [command] } });
const commands = createDesktopCommands(mod.contributes["desktop.command"] ?? []);
const [{ id }] = commands.actions;

test("only explicit, distinct global keys reference installed commands", () => {
  const binding = { version: 1, extensionId: "studio", action: "check", letter: "U" } as const;
  const source = defineExtension({ version: 1, id: "studio", contributes: { "desktop.globalShortcut": [binding] } });
  expect(() => createGlobalShortcuts(commands, [binding, binding])).toThrow("Duplicate");
  expect(() => createGlobalShortcuts(commands, [{ ...binding, action: "different" }])).toThrow("missing");
  expect(() => createGlobalShortcuts(commands, [{ ...binding, letter: "Shift+U" }])).toThrow("Invalid");
  const events: string[] = [];
  const listen = createGlobalShortcuts(commands, source.contributes["desktop.globalShortcut"] ?? []);
  let trigger: (key: string | null) => void = () => {};
  const subscribe = (letters: string[], notify: typeof trigger) => {
    expect(letters).toEqual(["U"]);
    trigger = notify;
    return () => { events.push("released"); };
  };
  const run = (key: string) => { events.push(key); };
  const unavailable = () => run("unavailable");
  expect(createGlobalShortcuts(commands, [])(subscribe, run, unavailable)).toBeUndefined();
  expect(listen(undefined, run, unavailable)).toBeUndefined();
  const stop = listen(subscribe, run, unavailable);
  trigger("session.new");
  trigger("U");
  stop?.();
  trigger("U");
  listen(subscribe, run, unavailable);
  trigger(null);
  trigger("U");
  expect(events).toEqual([id, "released", "unavailable"]);
});

function fixture() {
  const success: string[] = [];
  const errors: string[] = [];
  const runner = commandRunner(commands, { success: text => success.push(text), error: text => errors.push(text) });
  return { success, errors, runner };
}

test("a desktop command has no default shortcut and cannot replace an app command", () => {
  expect(commands.actions[0].defaultKeys).toBeNull();
  expect(commands.get("session.new")).toBeUndefined();
  expect(() => createDesktopCommands([command, command])).toThrow("Duplicate");
  expect(() => createDesktopCommands([{ ...command, action: "other:command" }])).toThrow();
  const entry = { ...command, action: "check" };
  const registered = createDesktopCommands([entry]);
  entry.action = "changed";
  expect(registered.get(id)?.action).toBe("check");
});

test("a keyboard trigger during a palette call runs once; switching workspaces discards late results", async () => {
  const { runner, success, errors } = fixture();
  const signals: AbortSignal[] = [];
  const late = Promise.withResolvers<{ ok: boolean; open: boolean }>();
  const server = { workspaceId: "one", client: {
    runExtensionCommand(payload: unknown, signal: AbortSignal) {
      signals.push(signal);
      expect(payload).toEqual({ extensionId: "studio", action: "check", args: { location: "west" }, context: { workspaceId: "one" } });
      return late.promise;
    },
  } };
  const first = runner.run(id, server);
  await runner.run(id, server);
  expect(signals.length).toBe(1);
  runner.cancel();
  expect(signals[0].aborted).toBe(true);
  await runner.run(id, { workspaceId: "two", client: { async runExtensionCommand() { return { ok: true, open: false }; } } });
  late.resolve({ ok: true, open: true });
  await first;
  expect(success).toEqual(["Closed"]);
  expect(errors).toEqual([]);
});

test("disconnected, refused and unsuccessful calls cannot produce success or replay a request", async () => {
  const { runner, success, errors } = fixture();
  let calls = 0;
  const server = { workspaceId: "one", client: { async runExtensionCommand() {
    calls++;
    if (calls === 1) throw Object.assign(new Error("private"), { status: 403 });
    if (calls === 2) return { ok: false, error: "private" };
    return { ok: true, isError: true };
  } } };
  await runner.run(id, null);
  await runner.run("session.new", server);
  for (let i = 0; i < 3; i++) await runner.run(id, server);
  expect(calls).toBe(3);
  expect(success).toEqual([]);
  expect(errors.length).toBe(4);
  expect(errors[1]).toContain("doesn’t allow");
  expect(errors.join(" ")).not.toContain("private");
});
