import { createExtensionKit, type ExtensionPolicy } from "@openwork/types/extension-points";
import type { ComputerExecutorProvider } from "../computers/executors/index.js";
import type { ActionFacts } from "../extensions/action-admission.js";
import type { ExtensionActionContribution } from "../extensions/index.js";
import type { ImageProvider } from "../extensions/image-service.js";
import type { TranscriptionTarget } from "../extensions/speech-service.js";
import type { ServerPermissionPolicies } from "../permission-policies.js";
import type { SessionHarness } from "../session-harness.js";
import type { WorkspaceSandboxProvider } from "../workspace-sandbox-provider.js";
export { defineProcessAction } from "../extensions/process-action.js";

type Points = {
  "server.extensionAction": ExtensionActionContribution;
  "models.image": ImageProvider;
  "models.transcribe": TranscriptionTarget;
  "extensions.call": ExtensionPolicy<ActionFacts>;
  "computer.executor": ComputerExecutorProvider;
  "session.harness": SessionHarness;
  "sandbox.provider": WorkspaceSandboxProvider;
} & { [K in keyof ServerPermissionPolicies]-?: NonNullable<ServerPermissionPolicies[K]>[number] };

export const { defineExtension, compose } = createExtensionKit<Points>({
  "server.extensionAction": "action",
  "models.image": "provider",
  "models.transcribe": "service",
  "extensions.call": "policy",
  "server.request": "policy",
  "server.approval": "policy",
  "attachments.add": "policy",
  "workspace.request": "policy",
  "computer.executor": "provider",
  "session.harness": "service",
  "sandbox.provider": "provider",
});
