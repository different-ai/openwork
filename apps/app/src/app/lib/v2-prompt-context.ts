export type PromptAttachment = {
  filename: string;
  mime: string;
  url: string;
  bytes?: number;
};

const CONTEXT_OPEN = "<openwork-context>";
const CONTEXT_CLOSE = "</openwork-context>";
const PASTED_OPEN = "<pasted-text>";
const PASTED_CLOSE = "</pasted-text>";

const NOTE_HEADER = "Workspace attachments:";
const NOTE_RE = /^Workspace attachments:(?:\n- [^:\n]+: "(?:\/|[A-Za-z]:\/|file:\/\/)[^\n]*"(?=\n|$))+/m;
const NOTE_LINE_RE = /^- ([^:\n]+?)(?: \((\d+(?:\.\d+)? (?:B|KB|MB|GB))\))?: (".*")$/;
const LEGACY_NOTE_RE = /Attached files were copied into this worker workspace for tool access:\n(?:- [^\n]*\n)*Use these paths with Read\/Bash\/MCP\/Docling when a tool needs the file bytes\.(?:\nYou cannot view video, audio or other binary files directly; inspect or edit them through Bash with command-line tools such as ffmpeg\.)?/;
const LEGACY_NOTE_LINE_RE = /^- ([^:\n]+?)(?: \((\d+(?:\.\d+)? (?:B|KB|MB|GB))\))?: .+ \((file:\/\/[^\n]*)\)$/;
const CONTEXT_RE = /(?:^|\n\n)<openwork-context>\n([\s\S]*)\n<\/openwork-context>$/;
const INLINE_RE = /<pasted-text>\n([\s\S]*?)\n<\/pasted-text>|<attachment>([^<>\n]+)<\/attachment>/g;

const BYTE_UNITS = ["B", "KB", "MB", "GB"] as const;

export function formatAttachmentBytes(bytes: number): string {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? Math.round(value) : Number(value.toFixed(1))} ${BYTE_UNITS[unit]}`;
}

function parseAttachmentBytes(value: string | undefined): number | undefined {
  const match = value?.match(/^(\d+(?:\.\d+)?) (B|KB|MB|GB)$/);
  if (!match?.[1] || !match[2]) return undefined;
  const unit = BYTE_UNITS.findIndex((item) => item === match[2]);
  return Math.round(Number(match[1]) * 1024 ** unit);
}

function attachmentFileUrl(path: string): string {
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  return /^[A-Za-z]:\//.test(path)
    ? `file:///${encoded.replace(/^([A-Za-z])%3A/, "$1:")}`
    : `file://${encoded}`;
}

function pathFromFileUrl(url: string): string | undefined {
  if (!url.startsWith("file:///")) return undefined;
  const encodedPath = url.slice(/^file:\/\/\/[A-Za-z]:\//.test(url) ? 8 : 7);
  try {
    const path = decodeURIComponent(encodedPath);
    return attachmentFileUrl(path) === url ? path : undefined;
  } catch {
    return undefined;
  }
}

export function attachmentNoteText(
  items: ReadonlyArray<{ filename: string; workspacePath: string; url: string; bytes?: number }>,
): string {
  if (items.length === 0) return "";
  const seen = new Set<string>();
  const lines = items.flatMap((item) => {
    const reference = pathFromFileUrl(item.url) ?? (item.url || item.workspacePath);
    if (seen.has(reference)) return [];
    seen.add(reference);
    const size = item.bytes === undefined ? "" : ` (${formatAttachmentBytes(item.bytes)})`;
    return [`- ${item.filename}${size}: ${JSON.stringify(reference)}`];
  });
  return [NOTE_HEADER, ...lines].join("\n");
}

function noteReferenceUrl(value: string): string | undefined {
  try {
    const reference: unknown = JSON.parse(value);
    if (typeof reference !== "string") return undefined;
    if (reference.startsWith("file://")) return reference;
    if (/^(?:\/|[A-Za-z]:\/)/.test(reference)) return attachmentFileUrl(reference);
  } catch {
    return undefined;
  }
}

function findAttachmentNote(text: string) {
  return text.match(NOTE_RE) ?? text.match(LEGACY_NOTE_RE);
}

function parseAttachmentNote(note: string): PromptAttachment[] {
  const legacy = !note.startsWith(NOTE_HEADER);
  return note.split("\n").flatMap((line) => {
    const match = line.match(legacy ? LEGACY_NOTE_LINE_RE : NOTE_LINE_RE);
    if (!match?.[1] || !match[3]) return [];
    const url = legacy ? match[3] : noteReferenceUrl(match[3]);
    if (!url) return [];
    const bytes = parseAttachmentBytes(match[2]);
    return [{ filename: match[1], mime: "application/octet-stream", url, ...(bytes === undefined ? {} : { bytes }) }];
  });
}

export function wrapPastedText(text: string): string {
  return `${PASTED_OPEN}\n${text}\n${PASTED_CLOSE}`;
}

export function attachmentMarker(filename: string): string {
  return `<attachment>${filename}</attachment>`;
}

export function attachmentNoteFilenames(text: string): string[] {
  const note = findAttachmentNote(text);
  return note ? parseAttachmentNote(note[0]).map((item) => item.filename) : [];
}

export function composeV2Prompt(words: string, context: readonly string[]): string {
  const blocks = context.filter((block) => block.trim());
  if (blocks.length === 0) return words;
  const block = `${CONTEXT_OPEN}\n${blocks.join("\n\n")}\n${CONTEXT_CLOSE}`;
  return words.trim() ? `${words}\n\n${block}` : block;
}

export type V2PromptSegment =
  | { kind: "text"; text: string }
  | { kind: "pasted"; text: string }
  | { kind: "attachment"; filename: string };

export type SplitV2Prompt = {
  segments: V2PromptSegment[];
  context: string | null;
  attachments: PromptAttachment[];
};

export function splitV2Prompt(text: string): SplitV2Prompt {
  let words = text;
  let context: string | null = null;
  const block = text.match(CONTEXT_RE);
  if (block && block.index !== undefined && block[1] !== undefined) {
    words = text.slice(0, block.index);
    context = block[1];
  } else {
    const note = findAttachmentNote(text);
    if (note && note.index !== undefined) {
      words = `${text.slice(0, note.index)}${text.slice(note.index + note[0].length)}`;
      context = note[0];
    }
  }
  const note = context === null ? null : findAttachmentNote(context);
  const segments: V2PromptSegment[] = [];
  let cursor = 0;
  for (const match of words.matchAll(INLINE_RE)) {
    if (match.index > cursor) segments.push({ kind: "text", text: words.slice(cursor, match.index) });
    segments.push(match[2] === undefined ? { kind: "pasted", text: match[1] ?? "" } : { kind: "attachment", filename: match[2] });
    cursor = match.index + match[0].length;
  }
  if (cursor < words.length) segments.push({ kind: "text", text: words.slice(cursor) });
  return { segments, context, attachments: note ? parseAttachmentNote(note[0]) : [] };
}
