import type { UIMessage } from "ai";
import { parseLocalPathReference } from "./local-path";

type OpenTargetKind = "url" | "file";
export type OpenTargetPreview = "browser" | "markdown" | "code" | "sheet" | "slides" | "document" | "image" | "pdf" | "html" | "text" | "external";

export type OpenTargetVerification = "verified-present" | "verified-missing" | "unverified" | "verification-error";

export interface TextData {
  kind: "text";
  data: string;
}

export interface BinaryData {
  kind: "binary";
  data: ArrayBuffer;
}

export type Data = TextData | BinaryData;

export type OpenTarget = {
  id: string;
  kind: OpenTargetKind;
  value: string;
  name: string;
  preview: OpenTargetPreview;
  confidence: number;
  reason: string;
  exists?: boolean;
  verification?: OpenTargetVerification;
  pathHints?: string[];
  resolvedPath?: string;
  fileScope?: "workspace" | "conversation";
  computerRevision?: string;
  size?: number;
  updatedAt?: number;
};

export function openTargetFromUrl(href: string): OpenTarget | null {
  const value = href.trim();
  try {
    if (!["http:", "https:"].includes(new URL(value).protocol)) return null;
  } catch {
    return null;
  }
  return {
    id: `url:${value}`, kind: "url", value, name: value,
    preview: "browser", confidence: 100, reason: "explicit link",
  };
}

export function sameOpenTargets(left: OpenTarget[], right: OpenTarget[]): boolean {
  return left.length === right.length && left.every((target, index) => {
    const other = right[index];
    return other !== undefined
      && target.id === other.id
      && target.kind === other.kind
      && target.value === other.value
      && target.name === other.name
      && target.preview === other.preview
      && target.confidence === other.confidence
      && target.reason === other.reason
      && target.exists === other.exists
      && target.verification === other.verification
      && target.resolvedPath === other.resolvedPath
      && target.fileScope === other.fileScope
      && target.computerRevision === other.computerRevision
      && target.size === other.size
      && target.updatedAt === other.updatedAt;
  });
}

const WORKSPACES_PREFIX_PATTERN = /^workspaces\/[^/]+\//i;
const WORKSPACE_ID_PREFIX_PATTERN = /^workspace\/(?:ws_[^/]+|\d+|[0-9a-f-]{6,})\//i;

const FILE_PATTERN = /(?:^|[\s"'`([{])((?:\.{1,2}[/\\]|~[/\\]|[/\\])?[\w.\-]+(?:[/\\][\w.\-]+)+\.[a-z][a-z0-9]{0,9}|[\w.\-]+\.[a-z][a-z0-9]{0,9})/gi;
const URL_PATTERN = /https?:\/\/[^\s)\]}>"'`]+/gi;
const SOCKET_PATTERN = /(?:ws|wss):\/\/[^\s)\]}>"'`]+/gi;
const SIDEBAR_ARTIFACT_FILE_PREVIEWS = new Set<OpenTargetPreview>(["markdown", "code", "sheet", "slides", "document", "image", "pdf", "html"]);
const CODE_EXTENSIONS = new Set([
  ".astro", ".bash", ".c", ".cc", ".cpp", ".cs", ".css", ".dart", ".ex", ".exs", ".go", ".graphql",
  ".h", ".hpp", ".java", ".js", ".jsx", ".kt", ".kts", ".lua", ".mjs", ".cjs", ".php", ".prisma",
  ".py", ".rb", ".rs", ".scss", ".sh", ".sql", ".svelte", ".swift", ".ts", ".tsx", ".vue", ".zig",
  ".json", ".jsonc", ".toml", ".xml", ".yaml", ".yml",
]);
const MARKDOWN_LINK_PATTERN = /\[([^\]\n]+)\]\(([^)\s]+)\)/g;
const ASSISTANT_ARTIFACT_MENTION_PATTERN = /\b(?:artifact|created|deck|deliverable|exported|file|generated|opened|presentation|saved|slides?|updated|wrote)\b/i;
const DISCOVERY_TOOL_NAMES = new Set(["glob", "grep", "search", "find"]);
const ARTIFACT_METADATA_TOOL_NAMES = new Set(["openwork_extension_call"]);
const WRITE_TOOL_NAMES = new Set([
  "apply_patch",
  "edit",
  "edit_file",
  "multi_edit",
  "multiedit",
  "patch",
  "str_replace_editor",
  "write",
  "write_file",
]);
const FILE_METADATA_KEYS = ["path", "file", "filePath", "filepath"];
const PATCH_FILE_PATTERN = /^\*\*\* (?:Add File|Update File):\s*(.+)$/gmi;
const PATCH_MOVE_TO_PATTERN = /^\*\*\* Move to:\s*(.+)$/gmi;
const URI_PATTERN = /^(?:https?|wss?|file):\/\//i;

type DeriveOpenTargetsOptions = {
  includeFileMentions?: boolean;
};

function normalizePath(path: string) {
  return path
    .trim()
    .replace(/[\\]+/g, "/")
    .replace(/^\.\//, "")
    .replace(WORKSPACES_PREFIX_PATTERN, "")
    .replace(WORKSPACE_ID_PREFIX_PATTERN, "");
}

function basename(value: string) {
  const clean = value.split(/[?#]/)[0] ?? value;
  return clean.split("/").filter(Boolean).pop() ?? value;
}

function extname(value: string) {
  const name = basename(value).toLowerCase();
  const index = name.lastIndexOf(".");
  return index >= 0 ? name.slice(index) : "";
}

export function classifyOpenTarget(value: string, kind: OpenTargetKind): OpenTargetPreview {
  if (kind === "url") return "browser";
  const ext = extname(value);
  if ([".md", ".markdown", ".mdx", ".mmd"].includes(ext)) return "markdown";
  if ([".csv", ".tsv", ".xlsx"].includes(ext)) return "sheet";
  if ([".ppt", ".pptx", ".pptm", ".pot", ".potx", ".odp", ".key", ".sxi"].includes(ext)) return "slides";
  if (ext === ".docx") return "document";
  if ([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"].includes(ext)) return "image";
  if (ext === ".pdf") return "pdf";
  if ([".html", ".htm"].includes(ext)) return "html";
  if (CODE_EXTENSIONS.has(ext)) return "code";
  if ([".txt", ".log"].includes(ext)) return "text";
  return "external";
}

export function openTargetFromWorkspaceFile(
  path: string,
  metadata: { size?: number; updatedAt?: number; computerRevision?: string } = {},
): OpenTarget | null {
  if (metadata.computerRevision) {
    const preview = classifyOpenTarget(path, "file");
    return {
      id: JSON.stringify(["computer", metadata.computerRevision, path]), kind: "file",
      value: path, name: path.split("/").at(-1) ?? path, fileScope: "workspace",
      preview: preview === "external" ? "code" : preview, confidence: 100, reason: "workspace tree",
      exists: true, verification: "verified-present", ...metadata,
    };
  }
  const target = targetFromFile(path, 100, "workspace tree");
  return target ? { ...target, exists: true, verification: "verified-present", ...metadata } : null;
}

function shouldScanAssistantFileMentions(text: string) {
  return ASSISTANT_ARTIFACT_MENTION_PATTERN.test(text);
}

function textWithoutRedundantMarkdownLinkLabels(text: string) {
  return text.replace(MARKDOWN_LINK_PATTERN, (match, label: string, href: string) => {
    const cleanLabel = label.trim();
    const cleanHref = href.trim();
    return cleanLabel === basename(filePathFromLinkHref(cleanHref)) ? `[](${cleanHref})` : match;
  });
}

export function filePathFromLinkHref(href: string): string {
  return parseLocalPathReference(href, { decode: true })?.path ?? href.trim();
}

export function filePathFromFileUrl(url: string): string | null {
  if (!/^file:\/\//i.test(url)) return null;
  return parseLocalPathReference(url)?.path ?? null;
}

function targetFromFile(path: string, confidence: number, reason: string): OpenTarget | null {
  const reference = parseLocalPathReference(path);
  if (!reference) return null;
  const normalized = normalizePath(reference.path);
  if (!normalized || normalized.length > 500 || !normalized.includes(".")) return null;
  return {
    id: `file:${normalized.toLowerCase()}`,
    kind: "file",
    value: normalized,
    name: basename(normalized),
    preview: classifyOpenTarget(normalized, "file"),
    confidence,
    reason,
  };
}

function targetFromUrl(url: string, confidence: number, reason: string): OpenTarget | null {
  const stripped = url.trim().replace(/[.,;:`\\]+$/, "");
  let clean = stripped;
  try {
    const parsed = new URL(stripped);
    if (/^\/+$/i.test(parsed.pathname) && !parsed.search && !parsed.hash) {
      clean = parsed.origin;
    }
  } catch {
  }
  if (!clean) return null;
  return {
    id: `url:${clean}`,
    kind: "url",
    value: clean,
    name: basename(clean) || clean,
    preview: "browser",
    confidence,
    reason,
  };
}

function addTarget(map: Map<string, OpenTarget>, target: OpenTarget | null) {
  if (!target) return;
  const existing = map.get(target.id);
  if (!existing || target.confidence >= existing.confidence) map.set(target.id, target);
}

function isArtifactTarget(target: OpenTarget) {
  return target.kind === "url" || target.kind === "file";
}

export function openTargetVerification(target: Pick<OpenTarget, "verification" | "exists">): OpenTargetVerification {
  return target.verification ?? (target.exists === true ? "verified-present" : target.exists === false ? "verified-missing" : "unverified");
}

export function isCollectibleArtifactTarget(target: OpenTarget) {
  return isOpenableFileTarget(target) && SIDEBAR_ARTIFACT_FILE_PREVIEWS.has(target.preview);
}

export function isOpenableFileTarget(target: OpenTarget) {
  return target.kind === "file" && openTargetVerification(target) === "verified-present";
}

export function isLocalhostBrowserTarget(target: OpenTarget) {
  return target.kind === "url" && /(?:https?|wss?):\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])/i.test(target.value);
}

function scanText(
  map: Map<string, OpenTarget>,
  text: string,
  confidence: number,
  reason: string,
  options: { includeFiles: boolean },
) {
  if (!text) {
    return;
  }

  let scanValue = text;

  MARKDOWN_LINK_PATTERN.lastIndex = 0;
  for (const match of text.matchAll(MARKDOWN_LINK_PATTERN)) {
    const href = match[2];
    if (!href) continue;
    if (/^(?:https?|wss?):\/\//i.test(href)) {
      addTarget(map, targetFromUrl(href, confidence, reason));
    } else if (options.includeFiles) {
      addTarget(map, targetFromFile(filePathFromLinkHref(href), confidence, reason));
    }
  }

  if (options.includeFiles) {
    scanValue = textWithoutRedundantMarkdownLinkLabels(text);
  }

  URL_PATTERN.lastIndex = 0;

  for (const match of scanValue.matchAll(URL_PATTERN)) {
    if (match[0]) addTarget(map, targetFromUrl(match[0], confidence, reason));
  }

  SOCKET_PATTERN.lastIndex = 0;

  for (const match of scanValue.matchAll(SOCKET_PATTERN)) {
    if (match[0]) addTarget(map, targetFromUrl(match[0], confidence, reason));
  }

  if (!options.includeFiles) return;

  FILE_PATTERN.lastIndex = 0;
  for (const match of scanValue.matchAll(FILE_PATTERN)) {
    if (match[1]) addTarget(map, targetFromFile(match[1], confidence, reason));
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function normalizedToolName(toolName: string) {
  return toolName.trim().toLowerCase().replace(/^functions[._-]/, "");
}

function isDiscoveryTool(toolName: string) {
  return DISCOVERY_TOOL_NAMES.has(normalizedToolName(toolName));
}

function isWriteTool(toolName: string) {
  return WRITE_TOOL_NAMES.has(normalizedToolName(toolName));
}

function isArtifactMetadataTool(toolName: string) {
  return ARTIFACT_METADATA_TOOL_NAMES.has(normalizedToolName(toolName));
}

function collectFileMetadataValues(value: unknown) {
  if (!isObject(value)) return [];
  const values: string[] = [];
  for (const key of FILE_METADATA_KEYS) {
    const file = value[key];
    if (typeof file === "string") values.push(file);
  }
  const files = value.files;
  if (Array.isArray(files)) {
    for (const file of files) {
      if (typeof file === "string") values.push(file);
    }
  }
  return values;
}

function collectNestedFileMetadataValues(value: unknown) {
  if (!isObject(value)) return [];
  return [value, value.result].flatMap(collectFileMetadataValues);
}

function collectPatchFileValues(value: unknown) {
  if (!isObject(value)) return [];
  const patchText = value.patchText ?? value.patch ?? value.diff;
  if (typeof patchText !== "string") return [];
  const values: string[] = [];
  PATCH_FILE_PATTERN.lastIndex = 0;
  for (const match of patchText.matchAll(PATCH_FILE_PATTERN)) {
    if (match[1]) values.push(match[1]);
  }
  PATCH_MOVE_TO_PATTERN.lastIndex = 0;
  for (const match of patchText.matchAll(PATCH_MOVE_TO_PATTERN)) {
    if (match[1]) values.push(match[1]);
  }
  return values;
}

function addFileValues(map: Map<string, OpenTarget>, values: string[], confidence: number, reason: string) {
  for (const value of values) {
    addTarget(map, targetFromFile(value, confidence, reason));
  }
}

const partOpenTargets = new WeakMap<UIMessage["parts"][number], Map<string, OpenTarget[]>>();

function extractPartOpenTargets(part: UIMessage["parts"][number], confidence: number, includeFileMentions: boolean) {
  const key = part.type === "text" ? `${confidence}:${includeFileMentions}` : "default";
  let variants = partOpenTargets.get(part);
  const cached = variants?.get(key);
  if (cached) return cached;

  const targets = new Map<string, OpenTarget>();
  if (part.type === "text" && typeof part.text === "string") {
    scanText(targets, part.text, confidence, "message", {
      includeFiles: includeFileMentions || (confidence === 65 && shouldScanAssistantFileMentions(part.text)),
    });
  } else if (part.type === "file") {
    const path = filePathFromFileUrl(part.url);
    if (path) {
      const target = targetFromFile(path, 95, "chat attachment");
      addTarget(targets, target && part.filename ? { ...target, name: part.filename } : target);
    }
  } else if (part.type === "source-document") {
    addTarget(
      targets,
      part.filename
        ? targetFromFile(part.filename, 95, "attachment source")
        : URI_PATTERN.test(part.title)
          ? targetFromUrl(part.title, 95, "attachment source")
          : targetFromFile(part.title, 95, "attachment source"),
    );
  } else if (part.type === "dynamic-tool") {
    const discoveryTool = isDiscoveryTool(part.toolName);
    const writeTool = isWriteTool(part.toolName);
    const artifactMetadataTool = isArtifactMetadataTool(part.toolName);

    if (writeTool) {
      addFileValues(
        targets,
        [part.input, part.output].flatMap(collectFileMetadataValues),
        95,
        "write tool metadata",
      );
      addFileValues(targets, collectPatchFileValues(part.input), 95, "patch metadata");
      if (typeof part.output === "string") {
        scanText(targets, part.output, 90, "write tool output", { includeFiles: true });
      }
    }

    if (artifactMetadataTool) {
      addFileValues(
        targets,
        [part.input, part.output].flatMap(collectNestedFileMetadataValues),
        95,
        "artifact tool metadata",
      );
    }

    if (!discoveryTool) {
      scanText(targets, JSON.stringify(part.output ?? part.input ?? ""), 75, "tool output", { includeFiles: false });
    }
  }

  const extracted = Array.from(targets.values());
  if (!variants) {
    variants = new Map();
    partOpenTargets.set(part, variants);
  }
  variants.set(key, extracted);
  return extracted;
}

const evidenceByPart = new WeakMap<UIMessage["parts"][number], OpenTarget[]>();

function extractFileEvidence(part: UIMessage["parts"][number]): OpenTarget[] {
  if (part.type !== "dynamic-tool" || part.state !== "output-available" || isDiscoveryTool(part.toolName)) return [];
  const cached = evidenceByPart.get(part);
  if (cached) return cached;
  const targets = new Map<string, OpenTarget>();
  const metadata = part.callProviderMetadata?.openwork;
  const mcpResult = metadata?.mcpResult;
  const failed = (isObject(part.output) && (part.output.error || part.output.isError === true || part.output.ok === false))
    || (isObject(mcpResult) && mcpResult.isError === true);
  if (failed) return [];
  const destinations = Array.isArray(metadata?.workspacePaths)
    ? metadata.workspacePaths.flatMap((entry) => isObject(entry) && typeof entry.resolved === "string" ? [entry.resolved] : [])
    : typeof metadata?.fileDestination === "string" ? [metadata.fileDestination] : [];
  const values = destinations.length ? destinations
    : [...[part.input, part.output].flatMap(collectNestedFileMetadataValues), ...collectPatchFileValues(part.input)];
  for (const value of values) {
    const reference = parseLocalPathReference(value);
    const target = reference && targetFromFile(reference.path, 95, "session tool metadata");
    if (target && reference) addTarget(targets, { ...target, id: `file:${reference.path}`, value: reference.path });
  }
  const result = Array.from(targets.values());
  evidenceByPart.set(part, result);
  return result;
}

export function deriveSessionFileEvidence(messages: UIMessage[]): OpenTarget[] {
  const targets = new Map<string, OpenTarget>();
  for (const message of messages) {
    for (const part of message.parts) {
      for (const target of extractFileEvidence(part)) addTarget(targets, target);
    }
  }
  return Array.from(targets.values());
}

export function deriveOpenTargets(messages: UIMessage[], options: DeriveOpenTargetsOptions = {}): OpenTarget[] {
  const targets = new Map<string, OpenTarget>();
  const includeFileMentions = options.includeFileMentions === true;

  for (const message of messages) {
    const confidence = message.role === "assistant" ? 65 : 40;
    for (const part of message.parts) {
      for (const target of extractPartOpenTargets(part, confidence, includeFileMentions)) {
        addTarget(targets, target);
      }
    }
  }

  return Array.from(targets.values())
    .filter(isArtifactTarget)
    .sort((left, right) => right.confidence - left.confidence)
    .map((target) => ({ ...target }));
}

export function createSessionTargetSelector() {
  let previous: {
    messages: UIMessage[];
    lastTargets: OpenTarget[];
    lastEvidence: OpenTarget[];
    result: { openTargets: OpenTarget[]; sessionFileEvidence: OpenTarget[] };
  } | undefined;

  return (messages: UIMessage[]) => {
    const last = messages.at(-1);
    const lastTargets = last?.parts.flatMap((part) => extractPartOpenTargets(part, last.role === "assistant" ? 65 : 40, false)) ?? [];
    const lastEvidence = last?.parts.flatMap(extractFileEvidence) ?? [];
    const prior = previous;
    if (prior && messages.length === prior.messages.length
      && sameOpenTargets(lastTargets, prior.lastTargets) && sameOpenTargets(lastEvidence, prior.lastEvidence)
      && messages.every((message, i) => i === messages.length - 1 || prior.messages[i] === message)) {
      return prior.result;
    }
    const targets = deriveOpenTargets(messages);
    const evidence = deriveSessionFileEvidence(messages);
    const result = {
      openTargets: prior && sameOpenTargets(prior.result.openTargets, targets) ? prior.result.openTargets : targets,
      sessionFileEvidence: prior && sameOpenTargets(prior.result.sessionFileEvidence, evidence) ? prior.result.sessionFileEvidence : evidence,
    };
    previous = { messages, lastTargets, lastEvidence, result };
    return result;
  };
}
