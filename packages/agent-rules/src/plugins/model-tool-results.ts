const MIN_REPEAT_CHARS = 1_024;
const INSPECTIONS = new Set([
  "read", "glob", "grep", "search", "webfetch", "browser_observe", "browser_tabs",
  "computer_discover", "computer_observe", "openwork_context", "openwork_query",
]);

type Line = { text: string; call: string };
type FileLines = Map<string, Map<number, Line>>;
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function shortenRead(text: string, call: string, files: FileLines): string {
  const lines = text.split("\n");
  const header = /^Read file (.+), lines (\d+)-(\d+)$/.exec(lines[0]);
  if (!header) return text;
  const start = Number(header[2]);
  const end = Number(header[3]);
  const count = end - start + 1;
  const hint = `[Output truncated. Continue reading with offset: ${end + 1}]`;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || count < 1) return text;
  if (lines.length !== count + 1 && !(lines.length === count + 2 && lines.at(-1) === hint)) return text;
  for (let i = 1; i <= count; i++) {
    if (!lines[i].startsWith(`${start + i - 1}: `)) return text;
  }

  const latest = files.get(header[1]) ?? new Map<number, Line>();
  files.set(header[1], latest);
  const output = [lines[0]];
  let shortened = false;
  let i = 1;
  while (i <= count) {
    const number = start + i - 1;
    const source = latest.get(number);
    if (!source || source.text !== lines[i] || source.call === call) {
      latest.set(number, { text: lines[i], call });
      output.push(lines[i++]);
      continue;
    }

    const first = i;
    let length = 0;
    while (i <= count) {
      const next = latest.get(start + i - 1);
      if (next?.call !== source.call || next.text !== lines[i]) break;
      length += lines[i++].length;
    }
    if (length >= MIN_REPEAT_CHARS) {
      shortened = true;
      output.push(`[Lines ${number}-${start + i - 2} match read ${source.call}]`);
    } else {
      for (let kept = first; kept < i; kept++) output.push(lines[kept]);
    }
  }
  if (!shortened) return text;
  if (lines.length === count + 2) output.push(hint);
  return output.join("\n");
}

export function reduceRepeatedToolResults(messages: unknown): void {
  if (!Array.isArray(messages)) return;
  const files: FileLines = new Map();
  const copies = new Map<string, Map<string, string>>();
  for (const message of messages) {
    if (!isRecord(message) || message.role !== "tool" || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (!isRecord(part) || part.type !== "tool-result" || part.providerExecuted || part.namespace != null
        || part.providerMetadata != null || typeof part.name !== "string" || !INSPECTIONS.has(part.name)
        || typeof part.id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(part.id)) continue;
      const result = part.result;
      if (!isRecord(result) || result.type !== "text" || typeof result.value !== "string") continue;
      const text = result.value;
      if (part.name === "read" && text.startsWith("Read file ")) {
        const value = shortenRead(text, part.id, files);
        if (value !== text) part.result = { ...result, value };
        continue;
      }
      if (text.length < MIN_REPEAT_CHARS) continue;
      const seen = copies.get(part.name) ?? new Map<string, string>();
      copies.set(part.name, seen);
      const earlier = seen.get(text);
      if (!earlier) seen.set(text, part.id);
      else if (earlier !== part.id) part.result = { ...result, value: `[Output identical to earlier ${part.name} result ${earlier}]` };
    }
  }
}

type Registration = { dispose(): Promise<void> };
type ModelRequest = { messages: unknown };
export type ToolResultsSession = {
  hook(name: "context" | "compaction", run: (event: ModelRequest) => Promise<void>): Promise<Registration>;
};

export default {
  id: "openwork.model-tool-results",
  async setup({ session }: { session: ToolResultsSession }) {
    const reduce = async (request: ModelRequest) => reduceRepeatedToolResults(request.messages);
    const context = await session.hook("context", reduce);
    const compaction = await session.hook("compaction", reduce);
    return async () => {
      await context.dispose();
      await compaction.dispose();
    };
  },
};
