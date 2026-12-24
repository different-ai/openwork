export const FILE_URL_RE = /^file:\/\//i;
export const HTTP_URL_RE = /^https?:\/\//i;

export type PastedTextSegment =
  | { kind: "text"; text: string }
  | { kind: "line-break" }
  | { kind: "tab" };

export type PastedTextChip = {
  id: string;
  label: string;
  text: string;
  lines: number;
  literal?: true;
};

const WHITESPACE_RE = /\s/;

export function isStandaloneHttpUrl(text: string) {
  return HTTP_URL_RE.test(text) && !WHITESPACE_RE.test(text);
}

export function shouldCollapsePastedText(text: string, wouldOverflowComposer: boolean) {
  return wouldOverflowComposer && !isStandaloneHttpUrl(text);
}

export type PasteTextOptions = { editorOwnsDraft: true };

export function createPastedTextChip(text: string, restoredLinkCount = 0, options?: PasteTextOptions): PastedTextChip {
  const id = `paste-${Math.random().toString(36).slice(2)}`;
  const lines = text.split(/\r?\n/).length;
  const part: PastedTextChip = {
    id,
    label: `${id.slice(-4)} · ${lines} lines${restoredLinkCount ? ` · ${restoredLinkCount} links` : ""}`,
    text,
    lines,
  };
  if (options?.editorOwnsDraft) part.literal = true;
  return part;
}

export function insertDraftToken(draft: string, token: string, offset?: number) {
  if (offset === undefined) return `${draft}${token}`;
  const at = Math.min(Math.max(offset, 0), draft.length);
  return `${draft.slice(0, at)}${token}${draft.slice(at)}`;
}

export function resolvePastedTextPlaceholders(text: string, pastedText: readonly Pick<PastedTextChip, "label" | "text" | "literal">[]) {
  let resolved = text;
  for (const part of pastedText) {
    const token = `[pasted text ${part.label}]`;
    resolved = part.literal ? resolved.replace(token, () => part.text) : resolved.replace(token, part.text);
  }
  return resolved;
}

export function splitPastedText(text: string) {
  const segments: PastedTextSegment[] = [];
  for (const part of text.split(/(\r?\n|\t)/)) {
    if (part === "\n" || part === "\r\n") {
      segments.push({ kind: "line-break" });
    } else if (part === "\t") {
      segments.push({ kind: "tab" });
    } else if (part) {
      segments.push({ kind: "text", text: part });
    }
  }
  return segments;
}
