import { expect, test } from "bun:test";
import { createOpenworkServerClient } from "@/app/lib/openwork-server";
import { createRouteSessionAtEndpoint } from "@/react-app/shell/route-workspaces";

const baseUrl = "http://fixture.invalid";
const mountedBaseUrl = `${baseUrl}/workspace/ws`;
const endpoint = { baseUrl, mountedBaseUrl, opencodeBaseUrl: `${mountedBaseUrl}/opencode2`, workspaceId: "ws", token: "fixture", client: createOpenworkServerClient({ baseUrl }) };

test("V2 artifact create classifies only the exact proxy pre-admission response as retryable", async () => {
  const nativeFetch = globalThis.fetch;
  const body = { code: "engine_v2_preview_not_running" };
  const marked = { "X-OpenWork-Session-Create-Admission": "not-admitted" };
  let posts = 0;
  try {
    for (const [reply, classified] of [
      [() => Response.json(body, { status: 503, headers: marked }), true],
      [() => Response.json(body, { status: 503 }), false],
      [() => Response.json(body, { status: 500, headers: marked }), false],
      [() => Response.json({ code: "opencode_unreachable" }, { status: 503, headers: marked }), false],
      [() => Response.json({ code: "rejected" }, { status: 400 }), false],
      [() => Response.json({}, { status: 200 }), false],
      [() => { throw new TypeError("fetch failed"); }, false],
    ] satisfies [() => Response, boolean][]) {
      let request: Request | undefined;
      globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
        request = new Request(input, init);
        posts += 1;
        return reply();
      }, nativeFetch);
      try {
        await createRouteSessionAtEndpoint(endpoint, "/fixture", undefined, { reportAdmissionRejection: true });
        throw new Error("Expected session create to reject");
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
        expect(error instanceof Error ? error.name === "RouteSessionCreateNotAdmitted" : false).toBe(classified);
      }
      expect(request?.method).toBe("POST");
      expect(request && new URL(request.url).pathname).toBe("/workspace/ws/opencode2/api/session");
    }
    expect(posts).toBe(7);
  } finally {
    globalThis.fetch = nativeFetch;
  }
});
