import { z } from "zod";
import { chatCheckoutSchema } from "@openwork/types/den/billing-plans";
import { slackReviewIdSchema } from "@openwork/types/den/remote-sessions";

import { WEB_HANDOFF_PREFIX as prefix } from "@/app/lib/gateway-runtime";

const visitor = z.object({
  text: z.string().min(1),
  started: z.number(),
  returning: z.boolean(),
  scope: z.string().nullable(),
});

export function readWebHandoff<T>(key: string, schema: z.ZodType<T>): T | null {
  try {
    const value = window.sessionStorage.getItem(prefix + key);
    if (value) return schema.safeParse(JSON.parse(value)).data ?? null;
  } catch { return null; }
  return null;
}

export function writeWebHandoff(key: string, value: unknown) {
  try {
    if (value === null) window.sessionStorage.removeItem(prefix + key);
    else window.sessionStorage.setItem(prefix + key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function captureSlackReview(url: URL) {
  const match = url.pathname === "/" && /^#slack_review=([a-f0-9]{64})$/.exec(url.hash);
  if (!match) return;
  if (writeWebHandoff("slack", match[1])) window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}`);
}

export function slackReview(key = "slack") {
  return readWebHandoff(key, slackReviewIdSchema);
}

export function saveVisitorDraft(text: string, returning = false) {
  return writeWebHandoff("visitor", text ? { text, started: Date.now(), returning, scope: null } : null);
}

export function visitorDraft(scope?: string) {
  const draft = readWebHandoff("visitor", visitor);
  if (!draft || Math.abs(Date.now() - draft.started) > 60 * 60 * 1000) return "";
  if (!scope) return draft.scope ? "" : draft.text;
  if (!draft.returning || (draft.scope && draft.scope !== scope)) return "";
  if (!draft.scope && !writeWebHandoff("visitor", { ...draft, scope })) return "";
  return draft.text;
}

const session = z.string().regex(/^ses_[a-zA-Z0-9_-]+$/).max(160);
const checkout = chatCheckoutSchema.extend({
  sessionId: z.string().min(1).max(256).nullable(),
  chat: session.nullable(),
});
const checkoutReturn = z.object({
  reference: z.string().uuid(),
  kind: z.enum(["web", "models"]),
  sessionId: z.string().min(1).max(256).nullable(),
  canceled: z.boolean(),
});
export type WebCheckout = z.infer<typeof checkout>;

export function pendingCheckout(scope: string) {
  return readWebHandoff(`checkout:${scope}`, checkout);
}

export function saveCheckout(scope: string, value: WebCheckout | null) {
  if (value && !checkout.safeParse(value).success) return false;
  return writeWebHandoff(`checkout:${scope}`, value);
}

export function captureCheckoutReturn(url: URL) {
  const query = url.searchParams;
  if (url.pathname !== "/" || !query.has("checkout_ref")) return;
  const fields = ["checkout_ref", "return", "session_id", "checkout"];
  const input = checkoutReturn.safeParse({
    reference: query.get("checkout_ref"), kind: query.get("return"),
    sessionId: query.get("session_id"), canceled: query.get("checkout") === "canceled",
  });
  const valid = input.success && input.data.canceled === (input.data.sessionId === null)
    && (input.data.canceled || !query.has("checkout")) && fields.every(key => query.getAll(key).length <= 1);
  writeWebHandoff("return", valid ? input.data : "invalid");
  fields.forEach(key => query.delete(key));
  window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
}

export function checkoutIntent(receipt: WebCheckout | null) {
  const incoming = readWebHandoff("return", z.union([checkoutReturn, z.literal("invalid")]));
  if (!incoming) return null;
  if (incoming === "invalid" || !receipt?.sessionId || incoming.reference !== receipt.reference
    || incoming.kind !== (receipt.product === "web" ? "web" : "models")
    || (!incoming.canceled && incoming.sessionId !== receipt.sessionId)) return "mismatch";
  return incoming.canceled ? "withdraw" : "check";
}
