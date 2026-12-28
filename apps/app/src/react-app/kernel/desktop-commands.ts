import { createExtensionBindings } from "@openwork/types/extension-points";
import type { OpenworkServerClient } from "@/app/lib/openwork-server";

export type DesktopCommand = Readonly<{
  version: 1;
  extensionId: string;
  action: string;
  label: string;
  keywords?: readonly string[];
  args?: () => Record<string, unknown>;
  message: (result: Readonly<Record<string, unknown>>) => string;
}>;

export type CommandId = `extension:${string}:${string}`;

export type GlobalShortcut = Readonly<{
  version: 1;
  extensionId: string;
  action: string;
  letter: string;
}>;

type Subscribe = (letters: string[], notify: (letter: string | null) => void) => () => void;

export function createGlobalShortcuts(commands: ReturnType<typeof createDesktopCommands>, entries: readonly GlobalShortcut[]) {
  if (entries.length > 8) throw new Error("Too many global shortcuts");
  const bindings = entries.map(({ extensionId, action, version, letter }) => {
    const id: CommandId = `extension:${extensionId}:${action}`;
    if (typeof letter !== "string" || !/^[A-Z]$/.test(letter) || !commands.get(id)) {
      throw new Error("Invalid global shortcut or missing desktop command");
    }
    return { key: letter, version, value: id };
  });
  const keys = createExtensionBindings({ id: "desktop.globalShortcut", version: 1, kind: "action" }, bindings);
  return (subscribe: Subscribe | undefined, run: (id: CommandId) => void, unavailable: () => void) => {
    if (!subscribe || !bindings.length) return;
    let active = true;
    const close = subscribe([...keys.describe().keys], letter => {
      if (!active) return;
      if (letter === null) {
        active = false;
        unavailable();
        return;
      }
      const command = keys.get(letter);
      if (command) run(command);
    });
    return () => { active = false; close(); };
  };
}

export function createDesktopCommands(entries: readonly DesktopCommand[]) {
  const definitions = entries.map(({ version, extensionId, action, label, keywords = [], args, message }) => {
    if (![extensionId, action].every(part => typeof part === "string" && /^[a-z][a-z0-9._-]{0,119}$/.test(part))
      || typeof label !== "string" || !label.trim() || label.length > 100 || !Array.isArray(keywords)
      || !keywords.every(keyword => typeof keyword === "string") || typeof message !== "function"
      || (args !== undefined && typeof args !== "function")) {
      throw new Error("Invalid desktop.command");
    }
    const id: CommandId = `extension:${extensionId}:${action}`;
    return {
      display: { id, label, keywords: [...keywords], defaultKeys: null },
      binding: { version, key: id, value: Object.freeze({ extensionId, action, args, message }) },
    };
  });
  const bindings = createExtensionBindings({ id: "desktop.command", version: 1, kind: "action" }, definitions.map(d => d.binding));
  return { get: bindings.get, actions: definitions.map(d => d.display) };
}

type ActiveServer = { workspaceId: string; client: Pick<OpenworkServerClient, "runExtensionCommand"> };
type Notify = { success: (message: string) => void; error: (message: string) => void };

export function commandRunner(commands: ReturnType<typeof createDesktopCommands>, notify: Notify) {
  const pending = new Map<string, AbortController>();
  async function run(id: string, server: ActiveServer | null) {
    const command = commands.get(id);
    if (!command || pending.has(id)) return;
    if (!server) {
      notify.error("Connect to the workspace server to run this command.");
      return;
    }
    const controller = new AbortController();
    pending.set(id, controller);
    const { signal } = controller;
    try {
      const result = await server.client.runExtensionCommand({
        extensionId: command.extensionId, action: command.action,
        args: command.args?.() ?? {}, context: { workspaceId: server.workspaceId },
      }, signal);
      if (signal.aborted) return;
      if (result?.ok !== true || (result.isError !== undefined && result.isError !== false)) throw new Error("Unsuccessful command");
      const message = command.message(result);
      if (typeof message !== "string" || !message.trim() || message.length > 300) throw new Error("Invalid command message");
      notify.success(message);
    } catch (error) {
      if (signal.aborted) return;
      const status = error instanceof Error && "status" in error ? error.status : null;
      if (status === 403) notify.error("This workspace doesn’t allow that command.");
      else if (status === 404) notify.error("That command isn’t installed on this workspace server.");
      else notify.error("Couldn’t confirm the result. Check the workspace before trying again.");
    } finally {
      if (pending.get(id) === controller) pending.delete(id);
    }
  }
  return {
    run,
    cancel() {
      for (const controller of pending.values()) controller.abort();
      pending.clear();
    },
  };
}
