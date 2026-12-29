import type { ModuleAction, ModulePermission, ModuleView } from "@openwork/types/modules";
import { runLocalAction } from "./local";

export type ModuleHost = {
  draft?: string;
  insert?: (text: string) => void;
  send?: (text: string) => Promise<void>;
  run: (moduleId: string, action: string, text?: string) => Promise<string>;
  setLayout: (layout: "grid" | "list", moduleId: string) => void;
  confirm: (message: string) => Promise<boolean>;
  current: () => boolean;
};

function assertCurrent(host: ModuleHost): void {
  if (!host.current()) throw new Error("This module action is no longer available here.");
}

function requirePermission(module: ModuleView, permission: ModulePermission): void {
  if (!module.permissions.includes(permission)) {
    throw new Error(`This module does not have the ${permission} permission.`);
  }
}

function actionInput(module: ModuleView, action: ModuleAction, host: ModuleHost, text?: string): string | undefined {
  const localText = action.kind === "insert" || action.kind === "send";
  switch (action.input) {
    case "draft":
      requirePermission(module, "composer.read");
      if (host.draft === undefined) throw new Error("There is no composer draft here.");
      return host.draft;
    case "text":
      if (text === undefined) throw new Error("This module action needs text.");
      return text;
    case "none":
      return localText ? action.text : undefined;
    case undefined:
      return localText ? action.text ?? text : undefined;
  }
}

export async function performAction(module: ModuleView, action: ModuleAction, host: ModuleHost, text?: string): Promise<string> {
  assertCurrent(host);
  const installed = module.actions.find((candidate) => candidate.id === action.id);
  if (!installed) throw new Error("This module does not offer that action.");

  try {
    switch (installed.kind) {
      case "insert": {
        requirePermission(module, "composer.insert");
        if (!host.insert) throw new Error("Text cannot be inserted here.");
        const input = actionInput(module, installed, host, text);
        if (!input?.trim()) throw new Error("There is no text to insert.");
        assertCurrent(host);
        host.insert(input);
        return "Inserted text into the composer.";
      }
      case "send": {
        requirePermission(module, "composer.send");
        if (!host.send) throw new Error("Messages cannot be sent from here.");
        const input = actionInput(module, installed, host, text);
        if (!input?.trim()) throw new Error("There is no text to send.");
        const description = installed.input === "draft" ? "this composer draft" : "this message";
        assertCurrent(host);
        const approved = await host.confirm(`${module.name} wants to send ${description} to this chat’s assistant. Review the exact text before sending:\n\n${input}`);
        assertCurrent(host);
        if (approved !== true) throw new Error("Message not sent.");
        await host.send(input);
        assertCurrent(host);
        return "Sent the message.";
      }
      case "local": {
        if (!installed.code) throw new Error("This local program is missing.");
        if (installed.result === "insert") {
          requirePermission(module, "composer.insert");
          if (!host.insert) throw new Error("Text cannot be inserted here.");
        }
        const input = actionInput(module, installed, host, text) ?? "";
        if (installed.input === "draft") {
          const approved = await host.confirm(`${module.name} wants to process this draft on this device. The result can be read by the caller.\n\n${input}`);
          assertCurrent(host);
          if (approved !== true) throw new Error("Draft not shared.");
        }
        const result = await runLocalAction(installed.code, installed.id, input);
        assertCurrent(host);
        if (installed.result === "insert" && result) host.insert?.(result);
        return result;
      }
      case "run": {
        if (module.hosting === "client") throw new Error("This module does not have a run host.");
        if (module.hosting === "remote") requirePermission(module, "connections.call");
        if (installed.result === "insert") {
          requirePermission(module, "composer.insert");
          if (!host.insert) throw new Error("Text cannot be inserted here.");
        }
        const input = actionInput(module, installed, host, text);
        if (installed.input === "draft") {
          const destination = module.hosting === "remote" ? "its connected service" : "the OpenWork module service";
          const mayForward = module.hosting === "sandbox" && (
            module.permissions.includes("models.request") || module.permissions.includes("connections.call")
          );
          const disclosure = mayForward ? " It may share the draft with its permitted models or connected services." : "";
          assertCurrent(host);
          const approved = await host.confirm(`${module.name} wants to send this composer draft to ${destination}.${disclosure} Review the exact text before sharing:\n\n${input}`);
          assertCurrent(host);
          if (approved !== true) throw new Error("Composer draft not shared.");
        }
        assertCurrent(host);
        const result = await host.run(module.id, installed.id, input);
        assertCurrent(host);
        if (installed.result === "insert" && result) host.insert?.(result);
        return result;
      }
      case "layout": {
        requirePermission(module, "artifacts.style");
        if (!installed.layout) throw new Error("This module action does not specify a layout.");
        assertCurrent(host);
        host.setLayout(installed.layout, module.id);
        return `Switched artifacts to ${installed.layout} view.`;
      }
    }
  } catch (error) {
    assertCurrent(host);
    throw error;
  }
}
