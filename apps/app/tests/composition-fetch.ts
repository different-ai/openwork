import { spyOn } from "bun:test";

type RequestHandler = (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>;

export function interceptRequests(handler: RequestHandler) {
  const browser: { fetch: RequestHandler } = globalThis;
  return spyOn(browser, "fetch").mockImplementation(handler);
}
