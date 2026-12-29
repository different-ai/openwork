import type { RestDecision, RestEditor, WakeSignal } from "./persistent-rest.js";
import { model } from "./persistent-turn-wire.js";

import { modelBehaviorPlan, type ModelBehaviorPlan } from "@openwork/types/model-behavior";

export type PersistentRoute = {
  plan?: ModelBehaviorPlan;
  scheduled?: ModelBehaviorPlan;
  providerID: string;
  modelID: string;
  endpoint: string;
  variant: string;
  pin: string;
  gateway: boolean;
  binding?: string;
};

export type PersistentOptions = {
  readonly routes: readonly PersistentRoute[];
  readonly rest?: boolean;
  readonly restDecision?: RestDecision;
  promptRoute?(metadata: unknown): Pick<PersistentRoute, "providerID" | "modelID" | "variant"> | null | undefined;
  verifyRequest?(route: PersistentRoute, request: Request): boolean;
  onRoutesChanged?(notify: () => void): () => void;
  onQueue?(notify: (sessionID: string, messageID: string) => void): void | (() => void);
  registerWake?(notify: (signal: WakeSignal) => Promise<boolean>): Promise<Registration>;
  authorize(route: PersistentRoute, signal: AbortSignal, sessionID: string): Promise<boolean>;
};

type Model = { readonly providerID: string; readonly id: string; readonly variant?: string };
type Session = { readonly parentID?: string; readonly model?: Model };
type Inference = { readonly sessionID: string; readonly model: Model; readonly kind: string };
type Registration = { dispose(): Promise<void> };
type Variant = { id: string; disabled?: boolean; settings?: Record<string, unknown> };
type Editor = {
  update(providerID: string, modelID: string, edit: (model: { variants: Variant[] }) => void): void;
};

type Tools = { tools: Record<string, unknown> };
type Hooks = {
  compaction: Tools;
  generate: Tools;
  prompt: { sessionID: string; messageID: string; delivery: "queue" | "steer"; metadata?: unknown };
  context: Tools & { sessionID: string; model: Model; messages: readonly { role: string; id?: string }[] };
  "model.request": Inference;
  "experimental.ws.handshake": Inference & { url: string };
  "http.request": Inference & { request: Request; response?: Response };
  "http.response": Inference & { request: Request; response: Response };
  retry: { sessionID: string; model: Model; decision: { retry: boolean } };
};

export type PersistentContext = {
  tool?: { transform(edit: (editor: RestEditor) => void): Promise<Registration> };
  model: { transform(edit: (editor: Editor) => void): Promise<Registration> };
  session: {
    get(input: { sessionID: string }): Promise<Session | undefined>;
    interrupt(input: { sessionID: string; resume: false }): Promise<unknown>;
    hook<K extends keyof Hooks>(name: K, handler: (event: Hooks[K]) => void | Promise<void>): Promise<Registration>;
  };
  event: {
    subscribe(options: {
      types: ("session.execution.succeeded" | "session.execution.failed" | "session.execution.interrupted" | "session.inbox.enqueued" | "session.inbox.cancelled")[];
      signal: AbortSignal;
    }): AsyncIterable<{ type: string; data: { sessionID: string; inboxID?: string } }>;
  };
};

export function marked(selection: Model) {
  return /^ow_(?:persist|behavior)_/.test(selection.variant ?? "");
}

function valid(route: PersistentRoute) {
  const pin = /^([a-z][a-z0-9-]{0,63}):([1-9][0-9]{0,9}):([a-f0-9]{64})$/.exec(route.pin);
  const ordinary = /^ow_behavior_[a-f0-9]{24}$/.test(route.variant);
  const plan = route.scheduled ?? route.plan;
  if (ordinary ? (!route.gateway || !route.plan || route.scheduled || plan?.persistent) :
      (route.plan || (route.scheduled && !route.scheduled.persistent))) return false;
  if (plan && !modelBehaviorPlan.safeParse(plan).success) return false;
  if (!pin || Number(pin[2]) > 0xffffffff || (!ordinary && !/^ow_persist_[a-f0-9]{24}$/.test(route.variant)) ||
      !route.providerID || !route.modelID || typeof route.gateway !== "boolean" ||
      (!route.gateway && route.modelID !== model)) return false;
  try {
    const url = new URL(route.endpoint);
    const loopback = url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname);
    return (url.protocol === "https:" || loopback) && !url.username && !url.password &&
      route.endpoint === url.origin + url.pathname && url.pathname.endsWith("/responses");
  } catch {
    return false;
  }
}

export function findRoute(options: PersistentOptions, selection: Model | undefined) {
  if (!selection || !marked(selection)) return;
  const matches = options.routes.filter(route => selection.providerID === route.providerID &&
    selection.id === route.modelID && selection.variant === route.variant);
  if (matches.length !== 1 || !valid(matches[0])) return;
  const route = { ...matches[0] };
  if (route.plan) route.plan = Object.freeze({ ...route.plan });
  if (route.scheduled) {
    const { persistent } = route.scheduled;
    if (!persistent) return;
    route.scheduled = Object.freeze({
      ...route.scheduled, persistent: Object.freeze({ ...persistent }),
    });
  }
  return Object.freeze(route);
}

export function sameRoute(a: PersistentRoute, b: PersistentRoute | undefined) {
  return b !== undefined && a.providerID === b.providerID && a.modelID === b.modelID &&
    a.endpoint === b.endpoint && a.pin === b.pin && a.variant === b.variant && a.gateway === b.gateway && a.binding === b.binding &&
    JSON.stringify(a.plan ?? a.scheduled) === JSON.stringify(b.plan ?? b.scheduled);
}

export function addVariants(editor: Editor, options: PersistentOptions) {
  for (const route of options.routes) {
    const { providerID, modelID, variant } = route;
    if (!findRoute(options, { providerID, id: modelID, variant })) continue;
    editor.update(providerID, modelID, item => {
      item.variants = item.variants.filter(entry => entry.id !== variant);
      const effort = route.plan?.effort;
      // OpenCode resolves settings over provider defaults. Match by setting, since
      // native IDs can be aliases, and never inherit a variant's headers or body.
      if (effort && !item.variants.some(entry => !entry.disabled &&
        !/^(?:ow_(?:persist|behavior)_|__openwork_fast_v1\/)/.test(entry.id) &&
        entry.settings?.reasoningEffort === effort)) return;
      item.variants.push({ id: variant, settings: effort ? { reasoningEffort: effort } : {} });
    });
  }
}
