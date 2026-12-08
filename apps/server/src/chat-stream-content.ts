import { record } from "./gateway-quota.js";

// OpenCode's compatible-chat decoder has separate string channels for text and reasoning.
function normalizeContent(delta: Record<string, unknown>): boolean {
  if (!Array.isArray(delta.content)) return false;
  const text: string[] = [];
  const reasoning: string[] = [];
  for (const part of delta.content) {
    if (!record(part)) return false;
    if (part.type === "text" && typeof part.text === "string") {
      text.push(part.text);
    } else if (part.type === "reasoning" && Array.isArray(part.summary)) {
      for (const item of part.summary) {
        if (!record(item)) return false;
        if (item.type === "summary_text" && typeof item.text === "string") reasoning.push(item.text);
        else if (item.type !== "summary_encrypted_text") return false;
      }
    } else {
      return false;
    }
  }
  if (text.length) delta.content = text.join("");
  else delete delta.content;
  if (reasoning.length && delta.reasoning_content == null) delta.reasoning_content = reasoning.join("");
  return true;
}

function normalizeFrame(frame: string): string {
  if (!frame.includes('"content"') || !frame.includes("[")) return frame;
  const lines = frame.split(/\r\n|\r|\n/);
  const data = lines.filter(line => line.startsWith("data:"));
  let event: unknown;
  try { event = JSON.parse(data.map(line => line.slice(5)).join("\n")); } catch { return frame; }
  if (!record(event) || !Array.isArray(event.choices)) return frame;
  let changed = false;
  for (const choice of event.choices) {
    if (record(choice) && record(choice.delta) && normalizeContent(choice.delta)) changed = true;
  }
  if (!changed) return frame;
  const first = lines.findIndex(line => line.startsWith("data:"));
  lines[first] = "data: " + JSON.stringify(event);
  return lines.filter((line, i) => i === first || !line.startsWith("data:")).join("\n");
}

// Frame before normalizing: a network read can split either JSON or the blank line.
// Oversized events pass through without imposing a new response size limit on providers.
export function createChatStreamNormalizer() {
  const limit = 2 * 1024 * 1024;
  const separator = /(?:\r\n|\r(?!\n)|\n)(?:\r\n|\r(?!\n)|\n)/g;
  let pending = "";
  let scanFrom = 0;
  let passthrough = false;
  return (chunk: string, done: boolean): string => {
    pending += chunk;
    separator.lastIndex = scanFrom;
    let start = 0;
    const out: string[] = [];
    for (let match; (match = separator.exec(pending));) {
      if (!done && separator.lastIndex === pending.length && pending.endsWith("\r")) break;
      const frame = pending.slice(start, match.index);
      out.push(passthrough || frame.length > limit ? frame : normalizeFrame(frame), match[0]);
      start = separator.lastIndex;
      passthrough = false;
    }
    pending = pending.slice(start);
    scanFrom = Math.max(0, pending.length - 3);
    if (done) {
      out.push(pending);
      pending = "";
    } else if (passthrough || pending.length > limit) {
      out.push(pending.slice(0, scanFrom));
      pending = pending.slice(scanFrom);
      scanFrom = 0;
      passthrough = true;
    }
    return out.join("");
  };
}
