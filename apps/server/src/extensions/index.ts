import { createExtensionBindings, type ExtensionBinding } from "@openwork/types/extension-points";
import {
  googleWorkspaceCloudRequired,
  type ConnectSnapshot,
} from "../connect-state.js";
import type { EnvService } from "../env-file.js";
import { ApiError } from "../errors.js";
import { InvalidWorkerInput } from "./process-action.js";
import type { ServerConfig } from "../types.js";
import type { PreparedDriveUploadFile } from "./approved-drive-upload.js";
import { DRIVE_UPLOAD_PERMISSION, SLACK_UPLOAD_PERMISSION } from "./cloud-upload-constants.js";
import { callImageAction, imageDescriptors } from "./openai-image-generation.js";
import { selectedImageProvider, type ImageAccess, type ImageMeter, type ImageProvider } from "./image-service.js";
import {
  callOpenWorkCloudUploadAction,
  OPENWORK_CLOUD_UPLOAD_ACTIONS,
} from "./cloud-uploads.js";

type ActionDescriptor = {
  extensionId: string;
  action: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

type ActionInput = Readonly<{
  extensionId: string;
  action: string;
  args: Record<string, unknown>;
  context: Record<string, unknown>;
  signal: AbortSignal;
}>;

export type ExtensionActionContribution = Readonly<ActionDescriptor & {
  version: 1;
  handle: (input: ActionInput) => Record<string, unknown> | Promise<Record<string, unknown>>;
}>;

type BuiltinHost = {
  config: ServerConfig;
  env: EnvService;
  approvedDriveFile?: PreparedDriveUploadFile;
  approvedInChat: boolean;
  imageAccess?: ImageAccess;
};

type RegisteredAction = {
  descriptor: ActionDescriptor;
  invoke: (input: ActionInput, host: BuiltinHost) => Promise<unknown>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStringField(value: Record<string, unknown>, key: string): string {
  const field = value[key];
  return typeof field === "string" ? field.trim() : "";
}

function actionKey(extensionId: string, action: string) {
  return JSON.stringify([extensionId, action]);
}

function bindAction(
  version: 1,
  { extensionId, action, title, description, inputSchema }: ActionDescriptor,
  invoke: RegisteredAction["invoke"],
): ExtensionBinding<RegisteredAction> {
  if ([extensionId, action, title, description].some(field => typeof field !== "string" || !field.trim())
    || extensionId !== extensionId.trim() || action !== action.trim()
    || !isRecord(inputSchema) || inputSchema.type !== "object") {
    throw new Error("Invalid extension action descriptor");
  }
  if (extensionId === "google-workspace") throw new Error("Local Google Workspace actions are retired");
  const descriptor = structuredClone({ extensionId, action, title, description, inputSchema });
  return { version, key: actionKey(extensionId, action), value: { descriptor, invoke } };
}

function assertActive(signal: AbortSignal) {
  if (signal.aborted) throw new ApiError(499, "request_aborted", "Request was canceled");
}

const invokeUpload: RegisteredAction["invoke"] = ({ action, args, context, signal }, host) =>
  callOpenWorkCloudUploadAction(host.config, action, args, context, {
    signal,
    ...(action === DRIVE_UPLOAD_PERMISSION ? { approvedDriveFile: host.approvedDriveFile } : {}),
    ...(action === SLACK_UPLOAD_PERMISSION && host.approvedInChat ? { approvedInChat: host.approvedInChat } : {}),
  });

function bindContribution(contribution: ExtensionActionContribution) {
  const { version, handle } = contribution;
  if (typeof handle !== "function") throw new Error("Invalid extension action handler");
  return bindAction(version, contribution, async (input, { config }) => {
    if (config.readOnly) throw new ApiError(403, "read_only", "This server is read-only.");
    let result: unknown;
    try {
      result = await handle(input);
    } catch (error) {
      assertActive(input.signal);
      if (error instanceof InvalidWorkerInput) throw new ApiError(400, "invalid_payload", "Check the action arguments and size.");
      throw new ApiError(500, "extension_action_failed", "Extension action failed");
    }
    assertActive(input.signal);
    if (!isRecord(result)) throw new ApiError(500, "extension_action_failed", "Invalid extension action result");
    return result;
  });
}

export function createExperimentalExtensionActions(
  contributions: readonly ExtensionActionContribution[] = [], providers: readonly ImageProvider[] = [], meter?: ImageMeter,
) {
  const image = selectedImageProvider(providers, meter);
  const accounting = meter && { reserve: meter.reserve };
  const invokeImage: RegisteredAction["invoke"] = (input, host) =>
    callImageAction(host.config, host.env, input, image, accounting, host.imageAccess);
  const entries = [
    ...imageDescriptors(image).map(item => bindAction(1, item, invokeImage)),
    ...OPENWORK_CLOUD_UPLOAD_ACTIONS.map(item => bindAction(1, item, invokeUpload)),
    ...contributions.map(bindContribution),
  ];
  const bindings = createExtensionBindings<RegisteredAction>(
    { id: "server.extensionAction", version: 1, kind: "action" },
    entries,
  );
  const catalog = entries.map(({ value }) => value.descriptor);

  function has(extensionId: string, action: string) {
    return bindings.get(actionKey(extensionId.trim(), action.trim())) !== undefined;
  }

  function list(extensionId: string) {
    const filter = extensionId.trim();
    return structuredClone(filter ? catalog.filter(item => item.extensionId === filter) : catalog);
  }

  async function call(
    config: ServerConfig, env: EnvService, input: unknown, connectSnapshot?: ConnectSnapshot,
    signal = new AbortController().signal, approvedDriveFile?: PreparedDriveUploadFile, approvedInChat = false,
    imageAccess?: ImageAccess,
  ) {
    if (!isRecord(input)) {
      throw new ApiError(400, "invalid_payload", "Expected extension action call payload");
    }
    const extensionId = readStringField(input, "extensionId");
    const action = readStringField(input, "action");
    if (!extensionId || !action) {
      throw new ApiError(400, "invalid_payload", "extensionId and action are required");
    }
    if (extensionId === "google-workspace") {
      return googleWorkspaceCloudRequired(connectSnapshot?.cloudHealth ?? null);
    }
    const registered = bindings.get(actionKey(extensionId, action));
    if (!registered) {
      throw new ApiError(404, "extension_action_not_found", "OpenWork extension action not found");
    }
    assertActive(signal);
    const args = isRecord(input.args) ? input.args : {};
    const context = isRecord(input.context) ? input.context : {};
    const result = await registered.invoke(
      { extensionId, action, args, context, signal },
      { config, env, approvedDriveFile, approvedInChat, imageAccess },
    );
    if (result) return result;
    throw new ApiError(501, "extension_action_not_implemented",
      `${registered.descriptor.title} is registered but not implemented on openwork-server yet.`, { extensionId, action });
  }

  return Object.freeze({ has, list, call });
}

export const {
  list: listExperimentalExtensionActions,
  call: callExperimentalExtensionAction,
} = createExperimentalExtensionActions();
