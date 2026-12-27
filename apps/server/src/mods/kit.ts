import { createExtensionKit, type ExtensionPolicy } from "@openwork/types/extension-points";
import type { ComputerExecutorProvider } from "../computers/executors/index.js";
import type { ActionFacts } from "../extensions/action-admission.js";
import type { ExtensionActionContribution } from "../extensions/index.js";
import type { ServerPermissionPolicies } from "../permission-policies.js";
import type { SessionHarness } from "../session-harness.js";

type Points = {
  "server.extensionAction": ExtensionActionContribution;
  "extensions.call": ExtensionPolicy<ActionFacts>;
  "computer.executor": ComputerExecutorProvider;
  "session.harness": SessionHarness;
} & { [K in keyof ServerPermissionPolicies]-?: NonNullable<ServerPermissionPolicies[K]>[number] };

export const { defineExtension, compose } = createExtensionKit<Points>({
  "server.extensionAction": "action",
  "extensions.call": "policy",
  "attachments.add": "policy",
  "workspace.request": "policy",
  "computer.executor": "provider",
  "session.harness": "service",
});
