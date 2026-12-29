import { applyModelBehavior } from "@openwork/types/model-behavior";
import { denied, type ActiveTurn } from "./persistent-lease.js";
import type { PersistentOptions } from "./persistent-route.js";
import { model, record, timingItem, type Item } from "./persistent-turn-wire.js";

const marker = "x-openwork-persistent";

function enablesPersistent(body: Item) {
  const reasoning = body.reasoning;
  return (record(reasoning) && record(reasoning.experimental) && Object.hasOwn(reasoning.experimental, "persistent")) ||
    (Array.isArray(body.tools) && body.tools.some(tool => record(tool) && tool.type === "clock"));
}

function reserved(body: unknown) {
  if (!record(body)) return false;
  return Object.hasOwn(body, "openworkPersistent") || enablesPersistent(body) ||
    (Array.isArray(body.input) && body.input.some(item => record(item) &&
      (timingItem(item) || (item.type === "configuration_update" && enablesPersistent(item)))));
}

export async function checkOrdinary(request: Request) {
  if (request.headers.has(marker)) throw denied();
  if (request.method === "POST" && /\/responses\/?$/.test(new URL(request.url).pathname) &&
      reserved(await request.clone().json().catch(() => null))) throw denied();
}

// Responses can keep the original effort for prompt caching and change it in-band.
function resolvedEffort(body: Item) {
  let effort = record(body.reasoning) ? body.reasoning.effort : undefined;
  if (Array.isArray(body.input)) for (const item of body.input) {
    if (record(item) && item.type === "configuration_update" && record(item.reasoning) && "effort" in item.reasoning) {
      effort = item.reasoning.effort;
    }
  }
  return effort;
}

export async function prepareHttp(request: Request, active: ActiveTurn, sessionID: string, verify?: PersistentOptions["verifyRequest"]) {
  const { route, signal, turn } = active;
  const headers = new Headers(request.headers);
  if (request.method !== "POST" || request.url !== route.endpoint ||
      headers.get("x-opencode-session-id") !== sessionID || headers.has("x-opencode-parent-session-id") ||
      headers.has("x-parent-session-id") || /multi[_-]?agent/i.test(headers.get("openai-beta") ?? "") ||
      (headers.has(marker) && headers.get(marker) !== route.pin)) throw denied();
  const body: unknown = await request.clone().json();
  if (!record(body) || (body.model !== model && body.model !== route.modelID) ||
      (typeof body.openworkPersistent === "string" && body.openworkPersistent !== route.pin)) throw denied();
  if (!(await active.permitted()) || (verify && !verify(route, request))) throw denied();
  const cancel = AbortSignal.any([request.signal, signal]);
  if (route.plan || route.scheduled) {
    if ((body.instructions != null && typeof body.instructions !== "string") ||
      (body.reasoning != null && !record(body.reasoning)) ||
      (body.tools != null && (!Array.isArray(body.tools) || !body.tools.every(record))) ||
      (body.max_output_tokens != null && (typeof body.max_output_tokens !== "number" ||
        !Number.isSafeInteger(body.max_output_tokens) || body.max_output_tokens <= 0))) throw denied();
  }
  if (route.plan) {
    if (!route.gateway || route.plan.persistent || body.model !== route.modelID || reserved(body) ||
      headers.has(marker)) throw denied();
    const { effort, ...edits } = route.plan;
    if (effort && resolvedEffort(body) !== effort) throw denied();
    const next = applyModelBehavior(edits, body);
    headers.delete("content-length");
    active.monitor();
    return new Request(request, { body: JSON.stringify(next), headers, signal: cancel, redirect: "manual" });
  }
  const configured = route.scheduled ? applyModelBehavior(route.scheduled, body) : body;
  const prepared = turn.prepare({ ...configured, model }, cancel);
  prepared.model = route.gateway ? route.modelID : model;
  headers.delete("content-length");
  headers.delete(marker);
  if (route.gateway) headers.set(marker, route.pin);
  active.monitor();
  return new Request(request, { body: JSON.stringify(prepared), headers, signal: cancel, redirect: "manual" });
}
