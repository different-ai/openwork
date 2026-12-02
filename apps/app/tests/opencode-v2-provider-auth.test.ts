import { afterEach, expect, test } from "bun:test";
import { createClientV2, isOpencodeV2Client } from "../src/app/lib/opencode-v2-adapter";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test("V2 provider auth uses the integration API and workspace-scoped OAuth attempts", async () => {
  const requests: Array<{ method: string; path: string; body: unknown; authorization: string | null }> = [];
  globalThis.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    const body = request.method === "GET" || request.method === "DELETE" ? undefined : await request.json();
    requests.push({
      method: request.method,
      path: `${url.pathname}${url.search}`,
      body,
      authorization: request.headers.get("authorization"),
    });

    if (url.pathname === "/opencode2/api/integration") {
      return Response.json({ data: [{ id: "openai", methods: [{ id: "chatgpt", type: "oauth", label: "Sign in with ChatGPT" }] }] });
    }
    if (url.pathname.endsWith("/connect/key") && request.method === "POST") {
      return new Response(null, { status: 204 });
    }
    if (url.pathname.endsWith("/connect/oauth") && request.method === "POST") {
      return Response.json({ data: {
        attemptID: "con_test",
        url: "https://provider.example/oauth",
        instructions: "Finish provider sign-in",
        mode: "auto",
        time: { created: 1, expires: 2 },
      } });
    }
    if (url.pathname.endsWith("/connect/oauth/con_test") && request.method === "GET") {
      return Response.json({ data: { status: "pending", time: { created: 1, expires: 2 } } });
    }
    if (url.pathname.endsWith("/complete")) return new Response(null, { status: 204 });
    return new Response(null, { status: 404 });
  };

  const client = createClientV2("http://127.0.0.1:8787/opencode2", "/workspace/test", { token: "test-token" });
  expect(isOpencodeV2Client(client)).toBe(true);

  const integrations = await client.integration.list();
  expect(integrations.data).toEqual([{ id: "openai", methods: [{ id: "chatgpt", type: "oauth", label: "Sign in with ChatGPT" }] }]);
  const keyConnection = await client.integration.connectKey({ integrationID: "opencode", key: "synthetic-key" });
  expect(keyConnection.response.status).toBe(204);
  const attempt = await client.integration.connectOAuth({ integrationID: "openai", methodID: "chatgpt" });
  expect(attempt.data).toMatchObject({ attemptID: "con_test", mode: "auto" });
  const status = await client.integration.oauthStatus({ integrationID: "openai", attemptID: "con_test" });
  expect(status.data).toMatchObject({ status: "pending" });
  const completion = await client.integration.completeOAuth({ integrationID: "openai", attemptID: "con_test", code: "redirect-code" });
  expect(completion.response.status).toBe(204);

  expect(requests.map(({ method, path }) => [method, path])).toEqual([
    ["GET", "/opencode2/api/integration?location%5Bdirectory%5D=%2Fworkspace%2Ftest"],
    ["POST", "/opencode2/api/integration/opencode/connect/key?location%5Bdirectory%5D=%2Fworkspace%2Ftest"],
    ["POST", "/opencode2/api/integration/openai/connect/oauth?location%5Bdirectory%5D=%2Fworkspace%2Ftest"],
    ["GET", "/opencode2/api/integration/openai/connect/oauth/con_test?location%5Bdirectory%5D=%2Fworkspace%2Ftest"],
    ["POST", "/opencode2/api/integration/openai/connect/oauth/con_test/complete?location%5Bdirectory%5D=%2Fworkspace%2Ftest"],
  ]);
  expect(requests.every((request) => request.authorization === "Bearer test-token")).toBe(true);
  expect(requests[1]?.body).toEqual({ key: "synthetic-key" });
  expect(requests[2]?.body).toEqual({ methodID: "chatgpt" });
  expect(requests[4]?.body).toEqual({ code: "redirect-code" });
});
