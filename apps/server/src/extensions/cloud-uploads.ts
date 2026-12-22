import { readFile, realpath, stat } from "node:fs/promises";
import { GOOGLE_DRIVE_UPLOAD_MAX_BYTES } from "@openwork/types/google-drive-upload";
import { uploadDriveResumableFile } from "./drive-resumable-upload.js";
import type { PreparedDriveUploadFile } from "./approved-drive-upload.js";
import { basename, isAbsolute, relative, resolve } from "node:path";

import { readConnectCloudMcp } from "../connect-state.js";
import { ApiError } from "../errors.js";
import { externalFetch } from "../server-fetch.js";
import type { ServerConfig } from "../types.js";

import {
  OPENWORK_CLOUD_UPLOADS_EXTENSION_ID,
  OUTLOOK_ATTACHMENT_MAX_BYTES,
  OUTLOOK_DRAFT_PERMISSION,
  SLACK_UPLOAD_MAX_FILES,
  SLACK_UPLOAD_PERMISSION,
} from "./cloud-upload-constants.js";
export { OPENWORK_CLOUD_UPLOADS_EXTENSION_ID } from "./cloud-upload-constants.js";
const DIRECT_UPLOAD_MAX_BYTES = 4 * 1024 * 1024;
const DIRECT_UPLOAD_TIMEOUT_MS = 2 * 60 * 1000;
const SLACK_DIRECT_UPLOAD_ROUTE = "/v1/direct-uploads/slack/files";
const SLACK_CHANNEL_ID = /^[CGD][A-Z0-9]{8,}$/;
const SLACK_THREAD_TS = /^\d{1,12}\.\d{1,8}$/;
const SLACK_CONNECTION_ID = /^emc_[A-Za-z0-9]+$/;
const SLACK_COMMENT_MAX_LENGTH = 4_000;

export type CloudUploadDependencies = {
  readCloudMcp?: typeof readConnectCloudMcp;
  fetchImpl?: typeof externalFetch;
  signal?: AbortSignal;
  approvedDriveFile?: PreparedDriveUploadFile;
  approvedInChat?: boolean;
};

const workspacePathProperty = {
  type: "string",
  description: "Workspace-relative path or absolute path under an authorized workspace root.",
};

export const OPENWORK_CLOUD_UPLOAD_ACTIONS = [
  {
    extensionId: OPENWORK_CLOUD_UPLOADS_EXTENSION_ID,
    action: "drive_upload_file",
    title: "Upload a workspace file to Google Drive",
    description: "Uploads a workspace file to Google Drive outside model context, preserving bytes, basename and MIME type without Office conversion. Files above 4 MiB use direct resumable transport when enabled for the organization (Google's limit is 5 TiB). connectionId selects the requested Google account; omit only to use the default. Never retry an unconfirmed upload automatically.",
    inputSchema: {
      type: "object",
      properties: {
        path: workspacePathProperty,
        folderId: { type: "string", description: "Optional Google Drive parent folder id." },
        connectionId: { type: "string", pattern: "^(google-workspace|emc_[A-Za-z0-9]+)$", description: "Selected native Google Workspace connection; omission uses the default. Unavailable selections never fall back to another account." },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    extensionId: OPENWORK_CLOUD_UPLOADS_EXTENSION_ID,
    action: "gmail_create_draft_with_attachments",
    title: "Create a Gmail draft with workspace attachments",
    description: "Creates a reviewable Gmail draft with up to 4 MiB of attachments uploaded from authorized workspace paths through OpenWork Cloud outside model context. This does not send email. Pass connectionId to preserve the selected Google Workspace connection; omitting it uses the member's default connection.",
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "string", description: "Recipient email address." },
        cc: { type: "string", description: "Optional comma-separated Cc recipients." },
        bcc: { type: "string", description: "Optional comma-separated Bcc recipients." },
        subject: { type: "string", description: "Draft subject." },
        body: { type: "string", description: "Plain-text draft body." },
        threadId: { type: "string", description: "Optional Gmail thread id for a reply draft." },
        connectionId: { type: "string", pattern: "^(google-workspace|emc_[A-Za-z0-9]+)$", description: "Optional selected native Google Workspace connection namespace." },
        paths: {
          type: "array",
          items: workspacePathProperty,
          minItems: 1,
          maxItems: 10,
          description: "One to ten authorized workspace file paths.",
        },
      },
      required: ["to", "subject", "body", "paths"],
      additionalProperties: false,
    },
  },
  {
    extensionId: OPENWORK_CLOUD_UPLOADS_EXTENSION_ID,
    action: OUTLOOK_DRAFT_PERMISSION,
    title: "Create an Outlook draft with workspace attachments",
    description: "Creates a reviewable Outlook draft, or a reply draft to one message, with workspace files attached through OpenWork Cloud outside model context: up to ten files, each under 3 MB and 4 MiB in all. This does not send email. Pass connectionId to keep the selected Microsoft 365 connection; omitting it uses the member's default.",
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 50, description: "Recipient email addresses for a new draft; omit for a reply." },
        cc: { type: "array", items: { type: "string" }, maxItems: 50, description: "Optional Cc email addresses for a new draft." },
        bcc: { type: "array", items: { type: "string" }, maxItems: 50, description: "Optional Bcc email addresses for a new draft." },
        subject: { type: "string", description: "Subject of a new draft; omit for a reply." },
        body: { type: "string", description: "Draft body, or the reply text when replyToMessageId is set. Plain text unless bodyContentType is html." },
        bodyContentType: { type: "string", enum: ["text", "html"], description: "text (default) or html. Use html for links, line breaks, tables, or an HTML signature; markup sent as text shows as literal tags." },
        replyToMessageId: { type: "string", description: "Outlook message id to reply to; the reply keeps that message's recipients and subject." },
        connectionId: { type: "string", pattern: "^(microsoft-365|emc_[A-Za-z0-9]+)$", description: "Optional selected Microsoft 365 connection." },
        paths: {
          type: "array",
          items: workspacePathProperty,
          minItems: 1,
          maxItems: 10,
          description: "One to ten authorized workspace file paths.",
        },
      },
      required: ["body", "paths"],
      additionalProperties: false,
    },
  },
  {
    extensionId: OPENWORK_CLOUD_UPLOADS_EXTENSION_ID,
    action: SLACK_UPLOAD_PERMISSION,
    title: "Upload workspace files to Slack",
    description: "Uploads one to ten workspace files (4 MiB in all) to a Slack channel or a thread in it as the member through OpenWork Cloud outside model context. channelId is a Slack conversation ID, not a #name. Set threadTs to reply in a thread. connectionId selects one Slack connection and never falls back to another. Never retry an unconfirmed upload automatically.",
    inputSchema: {
      type: "object",
      properties: {
        channelId: { type: "string", pattern: SLACK_CHANNEL_ID.source, description: "Slack conversation ID, not a #name." },
        threadTs: { type: "string", pattern: SLACK_THREAD_TS.source, description: "Parent Slack message timestamp for a thread reply." },
        initialComment: { type: "string", minLength: 1, maxLength: SLACK_COMMENT_MAX_LENGTH, description: "Optional message shown with the files." },
        connectionId: { type: "string", pattern: SLACK_CONNECTION_ID.source, description: "Optional selected Slack connection. Unavailable selections never fall back to another connection." },
        paths: {
          type: "array",
          items: workspacePathProperty,
          minItems: 1,
          maxItems: SLACK_UPLOAD_MAX_FILES,
          description: "One to ten authorized workspace file paths.",
        },
      },
      required: ["channelId", "paths"],
      additionalProperties: false,
    },
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown, key: string) {
  if (!isRecord(value)) return "";
  const field = value[key];
  return typeof field === "string" ? field.trim() : "";
}

function readPaths(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function pushUniqueResolvedPath(paths: string[], path: string) {
  const trimmed = path.trim();
  if (!trimmed) return;
  const resolved = resolve(trimmed);
  if (!paths.includes(resolved)) paths.push(resolved);
}

export function isWithinRoot(path: string, root: string) {
  const child = relative(root, path);
  return child === "" || (!!child && !child.startsWith("..") && !isAbsolute(child));
}

export function allowedRoots(config: ServerConfig) {
  const roots: string[] = [];
  for (const workspace of config.workspaces) pushUniqueResolvedPath(roots, workspace.path);
  for (const root of config.authorizedRoots) pushUniqueResolvedPath(roots, root);
  return roots;
}

export function searchRoots(config: ServerConfig, context: Record<string, unknown>, roots: string[]) {
  const candidates: string[] = [];
  const directory = readString(context, "directory");
  const worktree = readString(context, "worktree");
  if (directory) pushUniqueResolvedPath(candidates, directory);
  if (worktree) pushUniqueResolvedPath(candidates, worktree);
  for (const workspace of config.workspaces) pushUniqueResolvedPath(candidates, workspace.path);
  for (const root of roots) pushUniqueResolvedPath(candidates, root);
  return candidates.filter((candidate) => roots.some((root) => isWithinRoot(candidate, root)));
}

export async function resolveAuthorizedFile(config: ServerConfig, context: Record<string, unknown>, requested: string, maxBytes = DIRECT_UPLOAD_MAX_BYTES) {
  const roots = allowedRoots(config);
  if (!roots.length) throw new ApiError(400, "invalid_payload", "No authorized workspace roots are available.");
  const realRoots: string[] = [];
  for (const root of roots) {
    try {
      pushUniqueResolvedPath(realRoots, await realpath(root));
    } catch (error) {
      if (!isRecord(error) || error.code !== "ENOENT") throw error;
    }
  }
  const candidates = isAbsolute(requested)
    ? [resolve(requested)]
    : searchRoots(config, context, roots).map((root) => resolve(root, requested));
  for (const candidate of candidates) {
    if (!roots.some((root) => isWithinRoot(candidate, root))) continue;
    try {
      const realCandidate = await realpath(candidate);
      if (!realRoots.some((root) => isWithinRoot(realCandidate, root))) continue;
      const info = await stat(realCandidate);
      if (!info.isFile()) continue;
      if (info.size < 1 || info.size > maxBytes) {
        throw new ApiError(413, "file_too_large", `Uploads support non-empty files up to ${maxBytes} bytes.`, {
          size: info.size,
          maxBytes,
        });
      }
      return realCandidate;
    } catch (error) {
      if (isRecord(error) && error.code === "ENOENT") continue;
      throw error;
    }
  }
  throw new ApiError(404, "file_not_found", "File was not found inside an authorized workspace root.", { path: requested });
}

export function mimeTypeForPath(path: string) {
  const lower = path.toLowerCase();
  if (lower.endsWith(".mp4")) return "video/mp4";
  if (lower.endsWith(".mov")) return "video/quicktime";
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".docx")) return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (lower.endsWith(".xlsx")) return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (lower.endsWith(".pptx")) return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  if (lower.endsWith(".csv")) return "text/csv";
  if (lower.endsWith(".txt")) return "text/plain";
  if (lower.endsWith(".md")) return "text/markdown";
  if (lower.endsWith(".json")) return "application/json";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  return "application/octet-stream";
}

export async function cloudUploadEndpoint(config: ServerConfig, suffix: string, dependencies: CloudUploadDependencies) {
  const cloud = await (dependencies.readCloudMcp ?? readConnectCloudMcp)(config);
  const endpoint = readString(cloud, "url");
  const headers = isRecord(cloud?.headers) ? cloud.headers : null;
  const authorization = headers && typeof headers.Authorization === "string"
    ? headers.Authorization
    : headers && typeof headers.authorization === "string"
      ? headers.authorization
      : "";
  if (!endpoint || !authorization) {
    throw new ApiError(409, "cloud_not_connected", "OpenWork Cloud must be connected before uploading files.");
  }
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new ApiError(409, "cloud_endpoint_invalid", "The configured OpenWork Cloud endpoint is invalid.");
  }
  const mcpSuffix = "/mcp/agent";
  if (!url.pathname.replace(/\/+$/, "").endsWith(mcpSuffix)) {
    throw new ApiError(409, "cloud_endpoint_invalid", "The configured OpenWork Cloud endpoint must end in /mcp/agent.");
  }
  url.pathname = `${url.pathname.replace(/\/+$/, "").slice(0, -mcpSuffix.length)}${suffix}`;
  url.search = "";
  url.hash = "";
  return { url, authorization };
}

function assertDirectUploadActive(signal?: AbortSignal, slack = false) {
  if (!signal?.aborted) return;
  if (slack) throw new ApiError(499, "slack_upload_cancelled", "Slack upload cancelled before dispatch.");
  throw new ApiError(499, "gmail_attachment_cancelled", "Gmail attachment upload cancelled before dispatch.");
}

async function appendWorkspaceFiles(
  form: FormData,
  config: ServerConfig,
  context: Record<string, unknown>,
  requestedPaths: string[],
  signal?: AbortSignal,
  { maxFileBytes = DIRECT_UPLOAD_MAX_BYTES, slack = false } = {},
) {
  const seenPaths = slack ? new Set<string>() : undefined;
  let totalBytes = 0;
  for (const requested of requestedPaths) {
    assertDirectUploadActive(signal, slack);
    const path = await resolveAuthorizedFile(config, context, requested, maxFileBytes);
    if (seenPaths?.has(path)) {
      throw new ApiError(400, "invalid_payload", "List each workspace file only once for a Slack upload.");
    }
    seenPaths?.add(path);
    const bytes = await readFile(path);
    assertDirectUploadActive(signal, slack);
    totalBytes += bytes.byteLength;
    if (totalBytes > DIRECT_UPLOAD_MAX_BYTES) {
      throw new ApiError(413, "files_too_large", `Direct uploads support ${DIRECT_UPLOAD_MAX_BYTES} bytes per request.`);
    }
    const filename = basename(path);
    form.append("file", new File([bytes], filename, { type: mimeTypeForPath(filename) }));
  }
}

function slackUploadUnconfirmed() {
  return new ApiError(502, "slack_upload_unconfirmed", "OpenWork Cloud did not confirm the Slack upload. The files may already be in Slack; check before trying again.", {
    outcome: "unknown",
    retryable: false,
  });
}

async function postDirectUpload(
  config: ServerConfig,
  suffix: string,
  form: FormData,
  dependencies: CloudUploadDependencies,
  signal?: AbortSignal,
) {
  const slack = suffix === SLACK_DIRECT_UPLOAD_ROUTE;
  assertDirectUploadActive(signal, slack);
  const endpoint = await cloudUploadEndpoint(config, suffix, dependencies);
  assertDirectUploadActive(signal, slack);
  let response: Response;
  try {
    response = await (dependencies.fetchImpl ?? externalFetch)(endpoint.url.toString(), {
      method: "POST",
      ...(slack ? { redirect: "error" } : {}),
      headers: { authorization: endpoint.authorization },
      body: form,
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(DIRECT_UPLOAD_TIMEOUT_MS)]) : AbortSignal.timeout(DIRECT_UPLOAD_TIMEOUT_MS),
    });
  } catch (error) {
    if (slack) throw slackUploadUnconfirmed();
    throw error;
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const upstreamCode = isRecord(payload) && typeof payload.error === "string" ? payload.error : undefined;
    if (slack && response.status >= 500 && upstreamCode !== "slack_api_error") throw slackUploadUnconfirmed();
    const message = isRecord(payload) && typeof payload.message === "string" ? payload.message : undefined;
    const fallbackMessage = `OpenWork Cloud could not upload the file: ${message ?? `HTTP ${response.status}`}`;
    throw new ApiError(response.status || 502, "cloud_upload_failed", (slack ? message : undefined) ?? fallbackMessage, {
      upstreamCode,
      ...(slack && isRecord(payload) && payload.outcome === "unknown" ? { outcome: "unknown" } : {}),
      ...(slack && isRecord(payload) && payload.retryable === false ? { retryable: false } : {}),
    });
  }
  if (slack && (!isRecord(payload) || payload.ok !== true)) throw slackUploadUnconfirmed();
  return payload;
}

async function uploadDriveFile(
  config: ServerConfig,
  args: Record<string, unknown>,
  context: Record<string, unknown>,
  dependencies: CloudUploadDependencies,
) {
  const requestedPath = readString(args, "path");
  if (!requestedPath) throw new ApiError(400, "invalid_payload", "path is required.");
  if (args.connectionId !== undefined && (typeof args.connectionId !== "string" || !/^(google-workspace|emc_[A-Za-z0-9]+)$/.test(args.connectionId))) {
    throw new ApiError(400, "invalid_payload", "connectionId must identify a native Google Workspace connection.");
  }
  const folderId = readString(args, "folderId");
  if (folderId && !/^[A-Za-z0-9_-]{1,512}$/.test(folderId)) throw new ApiError(400, "invalid_payload", "folderId is invalid.");
  dependencies.signal?.throwIfAborted();
  const approved = await dependencies.approvedDriveFile?.consume(args);
  const path = approved?.args.path ?? await resolveAuthorizedFile(config, context, requestedPath, GOOGLE_DRIVE_UPLOAD_MAX_BYTES);
  const info = approved?.info ?? await stat(path);
  if (info.size > DIRECT_UPLOAD_MAX_BYTES) {
    dependencies.signal?.throwIfAborted();
    const endpoint = await cloudUploadEndpoint(config, "/v1/direct-uploads/google-workspace/drive-upload-sessions", dependencies);
    const name = basename(path);
    const mimeType = mimeTypeForPath(name);
    let response: Response;
    try {
      response = await (dependencies.fetchImpl ?? externalFetch)(endpoint.url.toString(), {
        method: "POST", redirect: "error",
        headers: { authorization: endpoint.authorization, "content-type": "application/json" },
        body: JSON.stringify({ name, size: info.size, mimeType, folderId: folderId || undefined, connectionId: args.connectionId }),
        signal: dependencies.signal ? AbortSignal.any([dependencies.signal, AbortSignal.timeout(DIRECT_UPLOAD_TIMEOUT_MS)]) : AbortSignal.timeout(DIRECT_UPLOAD_TIMEOUT_MS),
      });
    } catch {
      throw new ApiError(502, "drive_upload_unconfirmed", "OpenWork Cloud did not confirm upload preparation. Do not retry automatically.");
    }
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      if (response.status === 404) throw new ApiError(413, "large_upload_unavailable", "This organization currently supports Drive uploads up to 4 MiB. Resumable uploads are not enabled or the server needs an update.");
      throw new ApiError(response.status, "cloud_upload_failed", isRecord(payload) && typeof payload.message === "string" ? payload.message : `OpenWork Cloud returned HTTP ${response.status}.`);
    }
    if (!isRecord(payload) || typeof payload.uploadUrl !== "string" || payload.size !== info.size) throw new ApiError(502, "invalid_upload_session", "OpenWork Cloud returned an invalid upload session.");
    await approved?.verify();
    return uploadDriveResumableFile({ path, ...(approved ? { file: approved.file, verifyFile: () => approved.verify() } : {}), size: info.size, mimeType, uploadUrl: payload.uploadUrl, fetch: dependencies.fetchImpl ?? externalFetch, signal: dependencies.signal });
  }
  const form = new FormData();
  if (approved) {
    const bytes = await approved.file.readFile({ signal: dependencies.signal });
    await approved.verify();
    const filename = basename(path);
    form.append("file", new File([bytes], filename, { type: mimeTypeForPath(filename) }));
  } else {
    await appendWorkspaceFiles(form, config, context, [requestedPath], dependencies.signal);
  }
  if (folderId) form.append("folderId", folderId);
  if (typeof args.connectionId === "string") form.append("connectionId", args.connectionId);
  return postDirectUpload(config, "/v1/direct-uploads/google-workspace/drive-files", form, dependencies, dependencies.signal);
}

async function createGmailDraftWithAttachments(
  config: ServerConfig,
  args: Record<string, unknown>,
  context: Record<string, unknown>,
  dependencies: CloudUploadDependencies,
) {
  if (args.connectionId !== undefined && (typeof args.connectionId !== "string" || !/^(google-workspace|emc_[A-Za-z0-9]+)$/.test(args.connectionId))) {
    throw new ApiError(400, "invalid_payload", "connectionId must be a native Google Workspace connection namespace.");
  }
  const paths = readPaths(args.paths);
  if (paths.length < 1 || paths.length > 10) {
    throw new ApiError(400, "invalid_payload", "paths must contain between one and ten workspace files.");
  }
  const form = new FormData();
  await appendWorkspaceFiles(form, config, context, paths, dependencies.signal);
  form.append("payload", JSON.stringify({
    to: readString(args, "to"),
    cc: readString(args, "cc") || undefined,
    bcc: readString(args, "bcc") || undefined,
    subject: readString(args, "subject"),
    body: typeof args.body === "string" ? args.body : "",
    threadId: readString(args, "threadId") || undefined,
    connectionId: args.connectionId,
  }));
  return postDirectUpload(config, "/v1/direct-uploads/google-workspace/gmail-drafts", form, dependencies, dependencies.signal);
}

function readAddresses(value: unknown, key: string) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim())) {
    throw new ApiError(400, "invalid_payload", `${key} must be a list of email addresses.`);
  }
  return value.map((item: string) => item.trim());
}

async function createOutlookDraftWithAttachments(
  config: ServerConfig,
  args: Record<string, unknown>,
  context: Record<string, unknown>,
  dependencies: CloudUploadDependencies,
) {
  if (args.connectionId !== undefined && (typeof args.connectionId !== "string" || !/^(microsoft-365|emc_[A-Za-z0-9]+)$/.test(args.connectionId))) {
    throw new ApiError(400, "invalid_payload", "connectionId must identify a Microsoft 365 connection.");
  }
  const paths = readPaths(args.paths);
  if (paths.length < 1 || paths.length > 10) {
    throw new ApiError(400, "invalid_payload", "paths must contain between one and ten workspace files.");
  }
  const body = typeof args.body === "string" ? args.body : "";
  const replyToMessageId = readString(args, "replyToMessageId");
  const to = readAddresses(args.to, "to");
  const cc = readAddresses(args.cc, "cc");
  const bcc = readAddresses(args.bcc, "bcc");
  const subject = readString(args, "subject");
  const bodyContentType = args.bodyContentType;
  if (bodyContentType !== undefined && bodyContentType !== "text" && bodyContentType !== "html") {
    throw new ApiError(400, "invalid_payload", "bodyContentType must be text or html.");
  }
  if (replyToMessageId && (to || cc || bcc || subject)) {
    throw new ApiError(400, "invalid_payload", "A reply keeps the original recipients and subject; pass only body and paths with replyToMessageId.");
  }
  if (!replyToMessageId && (!to?.length || !subject)) {
    throw new ApiError(400, "invalid_payload", "A new draft needs to and subject.");
  }
  const form = new FormData();
  await appendWorkspaceFiles(form, config, context, paths, dependencies.signal, { maxFileBytes: OUTLOOK_ATTACHMENT_MAX_BYTES });
  form.append("payload", JSON.stringify(replyToMessageId
    ? { replyToMessageId, comment: body, bodyContentType, connectionId: args.connectionId }
    : { to, cc, bcc, subject, body, bodyContentType, connectionId: args.connectionId }));
  try {
    return await postDirectUpload(config, "/v1/direct-uploads/microsoft-365/mail-drafts", form, dependencies, dependencies.signal);
  } catch (error) {
    if (error instanceof ApiError && isRecord(error.details) && error.details.upstreamCode === "feature_disabled") {
      throw new ApiError(409, "outlook_attachments_unavailable", "Outlook attachments are not turned on for this organization, so no draft was created.");
    }
    throw error;
  }
}

async function uploadSlackFiles(
  config: ServerConfig,
  args: Record<string, unknown>,
  context: Record<string, unknown>,
  dependencies: CloudUploadDependencies,
) {
  if (config.readOnly) throw new ApiError(403, "read_only", "Server is read-only");
  if (dependencies.approvedInChat !== true) {
    throw new ApiError(403, "file_send_approval_required", "Approve this upload in the chat first. Nothing was uploaded to Slack.");
  }
  const fields = ["channelId", "threadTs", "initialComment", "connectionId", "paths"];
  if (Object.keys(args).some((key) => !fields.includes(key))) {
    throw new ApiError(400, "invalid_payload", "A Slack upload only accepts channelId, threadTs, initialComment, connectionId, and paths.");
  }
  const { channelId, threadTs, connectionId } = args;
  if (typeof channelId !== "string" || !SLACK_CHANNEL_ID.test(channelId)) {
    throw new ApiError(400, "invalid_payload", "channelId must be a Slack conversation ID, not a #name.");
  }
  if (threadTs !== undefined && (typeof threadTs !== "string" || !SLACK_THREAD_TS.test(threadTs))) {
    throw new ApiError(400, "invalid_payload", "threadTs must be a Slack message timestamp, such as 1700000000.000100.");
  }
  const initialComment = args.initialComment === undefined ? undefined : readString(args, "initialComment");
  if (initialComment !== undefined && (!initialComment || initialComment.length > SLACK_COMMENT_MAX_LENGTH)) {
    throw new ApiError(400, "invalid_payload", "initialComment must be non-empty text of at most 4000 characters.");
  }
  if (connectionId !== undefined && (typeof connectionId !== "string" || !SLACK_CONNECTION_ID.test(connectionId))) {
    throw new ApiError(400, "invalid_payload", "connectionId must identify a Slack connection.");
  }
  const paths = readPaths(args.paths);
  if (!Array.isArray(args.paths) || paths.length !== args.paths.length || paths.length < 1 || paths.length > SLACK_UPLOAD_MAX_FILES) {
    throw new ApiError(400, "invalid_payload", "paths must contain between one and ten non-empty workspace file paths.");
  }

  const form = new FormData();
  await appendWorkspaceFiles(form, config, context, paths, dependencies.signal, { slack: true });
  form.append("payload", JSON.stringify({ channelId, threadTs, initialComment, connectionId }));
  try {
    return await postDirectUpload(config, SLACK_DIRECT_UPLOAD_ROUTE, form, dependencies, dependencies.signal);
  } catch (error) {
    if (error instanceof ApiError && isRecord(error.details) && error.details.upstreamCode === "feature_disabled") {
      throw new ApiError(409, "slack_uploads_unavailable", "Slack file uploads are not turned on for this organization, so nothing was uploaded.");
    }
    throw error;
  }
}

export async function callOpenWorkCloudUploadAction(
  config: ServerConfig,
  action: string,
  args: Record<string, unknown>,
  context: Record<string, unknown>,
  dependencies: CloudUploadDependencies = {},
) {
  if (action === "drive_upload_file") return uploadDriveFile(config, args, context, dependencies);
  if (action === "gmail_create_draft_with_attachments") {
    return createGmailDraftWithAttachments(config, args, context, dependencies);
  }
  if (action === OUTLOOK_DRAFT_PERMISSION) return createOutlookDraftWithAttachments(config, args, context, dependencies);
  if (action === SLACK_UPLOAD_PERMISSION) return uploadSlackFiles(config, args, context, dependencies);
  return null;
}
