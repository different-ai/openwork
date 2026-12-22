import { createHmac, timingSafeEqual } from "node:crypto";
import { record } from "./gateway-quota.js";

export function transportMac(key: string, sessionId: string, providerId: string, url: string, nonce: string) {
  return createHmac("sha256", key).update(JSON.stringify(["provider-budget-v2", sessionId, providerId, url, nonce])).digest("hex");
}

export function verifyBudgetTransport(key: string, origin: string, sessionId: string, receipt: unknown) {
  if (!record(receipt) || typeof receipt.providerId !== "string" || !/^ipr_[0-7][0-9a-hjkmnp-tv-z]{25}$/.test(receipt.providerId)
    || typeof receipt.url !== "string" || receipt.url.length > 1024 || typeof receipt.mac !== "string" || !/^[a-f0-9]{64}$/.test(receipt.mac)
    || typeof receipt.nonce !== "string" || !/^[a-f0-9]{24}$/.test(receipt.nonce)) return null;
  const route = `${origin}/api/v1/providers/${receipt.providerId}`;
  if (!receipt.url.startsWith(`${route}/`) || !/^[a-zA-Z0-9._~:/-]+$/.test(receipt.url)) return null;
  const expected = transportMac(key, sessionId, receipt.providerId, receipt.url, receipt.nonce);
  return timingSafeEqual(Buffer.from(receipt.mac), Buffer.from(expected)) ? { route, url: receipt.url } : null;
}
