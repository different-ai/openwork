import { createExtensionKit, type ExtensionPolicy } from "@openwork/types/extension-points";
import type { ComputerExecutorProvider } from "../computers/executors/index.js";
import type { ActionFacts } from "../extensions/action-admission.js";
import type { ExtensionActionContribution } from "../extensions/index.js";
import type { TranscriptionTarget } from "../extensions/speech-service.js";
import type { ServerPermissionPolicies } from "../permission-policies.js";

type Points = {
  "server.extensionAction": ExtensionActionContribution;
  "models.transcribe": TranscriptionTarget;
  "extensions.call": ExtensionPolicy<ActionFacts>;
  "computer.executor": ComputerExecutorProvider;
} & { [K in keyof ServerPermissionPolicies]-?: NonNullable<ServerPermissionPolicies[K]>[number] };

export const { defineExtension, compose } = createExtensionKit<Points>({
  "server.extensionAction": "action",
  "models.transcribe": "service",
  "extensions.call": "policy",
  "attachments.add": "policy",
  "workspace.request": "policy",
  "computer.executor": "provider",
});
