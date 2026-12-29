import { byteLength, canonical, clientRequestId, invalidResponse, maxBytes, model, record, type Item } from "./persistent-turn-wire.js";

function terminalStatus(type: unknown) {
  switch (type) {
    case "response.completed": return "completed";
    case "response.incomplete": return "incomplete";
    case "response.cancelled": return "cancelled";
    case "response.failed": return "failed";
  }
}

export function responseEvents(calls: Set<string>, responses: Set<string>, gatewayModel?: string) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const separator = /(?:\r\n|\r(?!\n)|\n)(?:\r\n|\r(?!\n)|\n)/g;
  const finished = new Map<number, Item>();
  const emitted = new Map<string, { index: number; done: boolean }>();
  const announced = new Map<number, Item>();
  const args = new Map<number, string>();
  let id: string | undefined;
  let bytes = 0;
  let buffer = "";
  let scan = 0;
  let terminal: Item | undefined;

  function identity(value: unknown) {
    if (value === undefined) return;
    if (typeof value !== "string" || !value || responses.has(value) || (id && value !== id)) throw invalidResponse();
    id = value;
  }

  function outputIndex(value: unknown) {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw invalidResponse();
    return value;
  }

  function frame(raw: string) {
    const data = raw.split(/\r\n|\r|\n/).filter(line => line.startsWith("data:"))
      .map(line => line.slice(5).trimStart()).join("\n");
    if (!data) return;
    if (data === "[DONE]" && terminal) return;
    if (terminal || data === "[DONE]") throw invalidResponse();
    const event: unknown = JSON.parse(data);
    if (!record(event) || typeof event.type !== "string") throw invalidResponse();
    identity(event.response_id);
    if (record(event.response)) {
      identity(event.response.id);
      if (event.response.model !== undefined && event.response.model !== model && event.response.model !== gatewayModel) throw invalidResponse();
    }
    if (event.type === "response.function_call_arguments.done") {
      const index = outputIndex(event.output_index);
      if (typeof event.arguments !== "string" || args.has(index)) throw invalidResponse();
      bytes += byteLength(data);
      if (bytes > maxBytes) throw invalidResponse();
      args.set(index, event.arguments);
    }
    if (event.type === "response.output_item.added" || event.type === "response.output_item.done") {
      if (!record(event.item)) throw invalidResponse();
      const call = clientRequestId(event.item);
      if (call) {
        const before = emitted.get(call);
        const done = event.type === "response.output_item.done";
        const index = outputIndex(event.output_index ?? finished.size);
        const prior = announced.get(index);
        if (calls.has(call) || (before && (!done || before.done || before.index !== index)) ||
            (prior && clientRequestId(prior) !== call)) throw invalidResponse();
        if (!done) announced.set(index, event.item);
        emitted.set(call, { index, done });
      }
    }
    if (event.type === "response.output_item.done") {
      const index = outputIndex(event.output_index ?? finished.size);
      if (!record(event.item) || finished.has(index)) throw invalidResponse();
      bytes += byteLength(data);
      if (bytes > maxBytes) throw invalidResponse();
      finished.set(index, event.item);
    }
    if (event.type === "error") terminal = { status: "failed", error: event.error ?? event };
    const status = terminalStatus(event.type);
    if (status) {
      if (!record(event.response) || (event.response.status !== undefined && event.response.status !== status)) {
        throw invalidResponse();
      }
      terminal = { ...event.response, status };
    }
  }

  function feed(value?: Uint8Array) {
    buffer += decoder.decode(value, { stream: !!value });
    separator.lastIndex = scan;
    let start = 0;
    for (let match; (match = separator.exec(buffer));) {
      if (value && separator.lastIndex === buffer.length && buffer.endsWith("\r")) break;
      const raw = buffer.slice(start, match.index);
      if (byteLength(raw) > maxBytes) throw invalidResponse();
      frame(raw);
      start = separator.lastIndex;
    }
    buffer = buffer.slice(start);
    if (buffer.length > maxBytes) throw invalidResponse();
    scan = Math.max(0, buffer.length - 3);
    return terminal !== undefined;
  }

  function finish() {
    feed();
    if (buffer) frame(buffer);
    if (!terminal) throw new Error("Persistent stream ended before a final response.");
    if (terminal.status !== "completed") return terminal;
    if (terminal.output === undefined) {
      if (!finished.size) throw invalidResponse();
      const output: Item[] = [];
      for (let i = 0; i < finished.size; i++) {
        const item = finished.get(i);
        if (!item) throw invalidResponse();
        output.push(item);
      }
      terminal.output = output;
    }
    if (!Array.isArray(terminal.output)) throw invalidResponse();
    for (const [index, item] of announced) {
      const final = terminal.output[index];
      if (!record(final) || final.type !== item.type || clientRequestId(final) !== clientRequestId(item) ||
          (item.id != null && item.id !== final.id) || (item.name != null && item.name !== final.name)) throw invalidResponse();
    }
    for (const [index, value] of args) {
      const final = terminal.output[index];
      if (!record(final) || final.type !== "function_call" || final.arguments !== value) throw invalidResponse();
    }
    for (const [index, item] of finished) {
      const final = terminal.output[index];
      if (!record(final)) throw invalidResponse();
      for (const key of Object.keys(item)) {
        if (item[key] != null && canonical(item[key]) !== canonical(final[key])) throw invalidResponse();
      }
    }
    return { ...terminal, id };
  }
  return { feed, finish };
}
