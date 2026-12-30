export type Item = Record<string, unknown>;
export const model = "gpt-6.3-astra";
const encoder = new TextEncoder();
export const byteLength = (text: string) => encoder.encode(text).byteLength;
export const maxBytes = 64 * 1024 * 1024;
export const invalidResponse = () => new Error("Invalid Persistent response.");
const invalidInput = () => new Error("Persistent requires a stateless Astra Responses request.");

export function record(value: unknown): value is Item {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function items(value: unknown): Item[] {
  if (!Array.isArray(value) || !value.every(record)) throw invalidInput();
  return value;
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function canonical(value: unknown) {
  return JSON.stringify(value, (_key, item: unknown) =>
    record(item) ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
}

function toolDefinition(tool: Item) {
  if (!text(tool.type) || tool.type === "multi_agent") throw invalidInput();
  if (tool.type !== "mcp") return tool;
  const { authorization, headers, ...definition } = tool;
  if (!text(tool.server_label) || (authorization != null && !text(authorization))) throw invalidInput();
  if (headers != null && (!record(headers) || !Object.values(headers).every(text))) throw invalidInput();
  return { ...definition, authorized: authorization != null, headers: record(headers) ? Object.keys(headers).sort() : [] };
}

function settings(body: Item, previous: string | undefined) {
  if (body.model !== model || body.type != null || body.conversation != null || body.previous_response_id != null ||
      body.truncation != null || body.multi_agent != null || body.configuration_update != null ||
      (body.background ?? false) !== false || (body.async ?? false) !== false || (body.deferred ?? false) !== false ||
      typeof (body.stream ?? false) !== "boolean" || !record(body.reasoning ?? {})) throw invalidInput();
  const reasoning = record(body.reasoning) ? { ...body.reasoning } : {};
  if (!record(reasoning.experimental ?? {})) throw invalidInput();
  const experimental = record(reasoning.experimental) ? reasoning.experimental : {};
  if (experimental.multi_agent != null) throw invalidInput();
  delete reasoning.effort;
  reasoning.experimental = { ...experimental, persistent: { deadline: "24h" } };
  const include = body.include ?? [];
  if (!Array.isArray(include) || !include.every(text)) throw invalidInput();
  const tools = items(body.tools ?? []).filter(tool => tool.type !== "clock");
  const signature = canonical([reasoning, tools.map(toolDefinition)]);
  if (previous !== undefined && signature !== previous) {
    throw new Error("Persistent reasoning, tools or MCP authorization requirements changed. Start a new turn.");
  }
  const request: Item = {
    ...body, store: false, reasoning, tools: [...tools, { type: "clock" }],
    include: [...new Set([...include, "reasoning.encrypted_content"])],
  };
  delete request.effort;
  delete request.reasoningEffort;
  delete request.reasoning_effort;
  delete request.openworkPersistent;
  return { request, signature };
}

const resultTypes = new Map([
  ["function_call", "function_call_output"], ["custom_tool_call", "custom_tool_call_output"],
  ["computer_call", "computer_call_output"], ["shell_call", "shell_call_output"],
  ["local_shell_call", "local_shell_call_output"], ["apply_patch_call", "apply_patch_call_output"],
  ["tool_search_call", "tool_search_output"], ["mcp_approval_request", "mcp_approval_response"],
]);
const resultKinds = new Set(resultTypes.values());

function key(entry: Item) {
  if (entry.type === "mcp_approval_response") return entry.approval_request_id;
  if (entry.type === "mcp_approval_request" || entry.type === "local_shell_call" ||
      entry.type === "local_shell_call_output") return entry.id;
  return entry.call_id;
}

function clientCall(entry: Item) {
  if (entry.type === "tool_search_call") return entry.execution === "client";
  if (entry.type === "shell_call" && record(entry.environment)) return entry.environment.type === "local";
  return true;
}

export function clientRequestId(entry: Item) {
  if (text(entry.type) && resultTypes.has(entry.type) && clientCall(entry)) {
    const id = key(entry);
    if (!text(id)) throw invalidResponse();
    return id;
  }
}

function validResult(item: Item) {
  if (item.type === "mcp_approval_response") return typeof item.approve === "boolean";
  if (item.type === "tool_search_output") return Array.isArray(item.tools) && item.tools.every(record);
  if (item.type === "apply_patch_call_output") return item.status === "completed" || item.status === "failed";
  if (item.type === "computer_call_output") return record(item.output);
  return typeof item.output === "string" || (Array.isArray(item.output) && item.output.every(record));
}

function results(input: Item[], history: Item[], expected: Map<string, string>) {
  const remaining = new Map(expected);
  const previous = new Set(history.filter(entry => resultKinds.has(String(entry.type))).map(key));
  const users = history.filter(entry => entry.role === "user");
  let user = 0;
  const ready: Item[] = [];
  for (const entry of input) {
    if (entry.role === "user") {
      const original = users[user++];
      if (ready.length || !original || JSON.stringify(entry.content) !== JSON.stringify(original.content)) {
        throw new Error("Queue new messages for the next turn.");
      }
    }
    const id = key(entry);
    if (!text(entry.type) || !resultKinds.has(entry.type)) {
      if (ready.length) throw invalidInput();
      continue;
    }
    if (!ready.length && text(id) && previous.delete(id)) continue;
    if (!text(id) || !expected.has(id) || expected.get(id) !== entry.type || !validResult(entry)) {
      throw new Error("Unexpected Persistent tool result.");
    }
    if (!remaining.delete(id)) throw new Error("Duplicate Persistent tool result.");
    ready.push(entry);
  }
  if (!ready.length || remaining.size) throw new Error("Missing Persistent tool result.");
  return ready;
}

export function timingItem(entry: Item) {
  return entry.type === "reasoning_deadline" || entry.type === "current_time_reminder" ||
    entry.type === "clock_call" || entry.type === "clock_call_output";
}

export function nextRequest(body: Item, history: Item[], pending: Map<string, string>, previous?: string) {
  const input = typeof body.input === "string" ? [{ role: "user", content: body.input }] : items(body.input);
  if (!input.length || input.some(entry => entry.type === "configuration_update" || entry.type === "item_reference" ||
    (!text(entry.type) && !text(entry.role)))) throw invalidInput();
  if (!history.length) {
    let freshPrompt = false;
    for (const entry of input) {
      if (timingItem(entry)) throw invalidInput();
      if (entry.role === "user") {
        if (!text(entry.content) && (!Array.isArray(entry.content) || !entry.content.length ||
            !entry.content.every(part => record(part) && text(part.type)))) throw invalidInput();
        freshPrompt = true;
      }
      if (text(entry.type) && resultKinds.has(entry.type)) freshPrompt = false;
    }
    if (!freshPrompt) throw invalidInput();
  }
  const { request, signature } = settings(body, previous);
  const next = history.length ? [...history, ...results(input, history, pending)] : input;
  request.input = next;
  if (byteLength(JSON.stringify(request)) > maxBytes) throw new Error("Persistent input too large.");
  return { request, signature, history: structuredClone(next) };
}

export function rememberCalls(input: Item[], calls: Set<string>) {
  for (const item of input) {
    const id = key(item);
    if (text(id)) calls.add(id);
  }
}

function utc(value: unknown) {
  if (!text(value) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)$/.test(value)) {
    throw invalidResponse();
  }
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 19) !== value.slice(0, 19)) {
    throw invalidResponse();
  }
  return time;
}

export function completed(data: Item, previousDeadline: number | undefined, calls: Set<string>) {
  if (!Array.isArray(data.output) || !data.output.every(record)) throw invalidResponse();
  const output: Item[] = data.output;
  const pending = new Map<string, string>();
  const clocks = new Set<string>();
  let deadline = previousDeadline;
  for (const entry of output) {
    if (!text(entry.type) || entry.type === "configuration_update") throw invalidResponse();
    if (entry.type === "reasoning_deadline") {
      const stamp = utc(entry.deadline);
      if (deadline !== undefined && stamp !== deadline) throw new Error("Persistent deadline changed.");
      if (entry.reason != null && entry.reason !== "activated" &&
          !(entry.reason === "turn_start" && deadline === undefined)) throw invalidResponse();
      deadline = stamp;
    }
    const kind = resultTypes.get(entry.type);
    const id = key(entry);
    if (entry.type === "current_time_reminder") utc(entry.current_time);
    if (entry.type === "clock_call") {
      if (!text(id) || calls.has(id)) throw invalidResponse();
      calls.add(id);
      clocks.add(id);
    } else if (entry.type === "clock_call_output") {
      if (!text(id) || !clocks.delete(id)) throw invalidResponse();
      utc(entry.output);
    } else if (kind && clientCall(entry)) {
      if (!text(id) || calls.has(id)) throw new Error("Invalid or duplicate Persistent tool call.");
      calls.add(id);
      pending.set(id, kind);
    } else if (text(id) && resultKinds.has(entry.type) && calls.has(id)) throw invalidResponse();
  }
  if (clocks.size) throw invalidResponse();
  if (pending.size && deadline === undefined) throw new Error("Missing Persistent UTC deadline.");
  return { output, deadline, pending };
}
