import { expect, test } from "bun:test";

import { interruptSessionTurn, sessionNeedsStop } from "../src/app/lib/opencode-interruption";
import { createClientV2 } from "../src/app/lib/opencode-v2-adapter";

test.each([200, 404])("V2 Stop withdraws only the interrupted tree's requests (child permission lookup: %s)", async childPermissionStatus => {
  const directory = "/tmp/v2-interruption";
  const rootID = "ses_root";
  const childID = "ses_child";
  const ids = [rootID, childID];
  const requests: string[] = [];
  const rejected: string[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    requests.push(`${request.method} ${path}`);
    if (path === "/opencode2/api/info") return Response.json({ version: "2.4.3" });
    if (path === "/opencode2/api/session/active") return Response.json({});
    const [, sessionID, resource, requestID] = path.match(/^\/opencode2\/api\/session\/([^/]+)(?:\/([^/]+))?(?:\/([^/]+)(?:\/reply)?)?$/) ?? [];
    if (ids.includes(sessionID)) {
      const questionID = `form_${sessionID}`;
      const permissionID = `perm_${sessionID}`;
      if (!resource) return Response.json({ id: sessionID, location: { directory }, ...(sessionID === childID ? { parentID: rootID } : {}) });
      if (resource === "message") return Response.json(sessionID === rootID ? [
        { id: "msg_user", type: "user", time: { created: 1 }, content: [] },
        { id: "msg_assistant", type: "assistant", time: { created: 2 }, content: [{
          type: "tool", id: "call_child", name: "subagent",
          state: { status: "running", input: {}, metadata: { sessionID: childID } },
        }] },
      ] : []);
      if (resource === "interrupt") return Response.json({ interrupted: true });
      if (resource === "form" && !requestID) return Response.json([{
        id: questionID, sessionID, metadata: { kind: "question" }, fields: [{ type: "string", key: "answer" }],
      }]);
      if (resource === "form" && requestID === questionID && request.method === "DELETE") {
        rejected.push(questionID);
        return new Response(null, { status: 204 });
      }
      if (resource === "permission" && !requestID) {
        if (sessionID === childID && childPermissionStatus === 404) return new Response(null, { status: 404 });
        return Response.json([{ id: permissionID, sessionID, action: "edit", resources: ["file.txt"] }]);
      }
      if (resource === "permission" && requestID === permissionID && request.method === "POST" && path.endsWith("/reply")) {
        const body = await request.json() as { reply?: string };
        if (body.reply === "reject") rejected.push(permissionID);
        return new Response(null, { status: 204 });
      }
    }
    return new Response(null, { status: 404 });
  } });
  try {
    const baseUrl = `http://127.0.0.1:${server.port}/opencode2`;
    const client = createClientV2(baseUrl, directory, {});
    await interruptSessionTurn(baseUrl, client, rootID, directory);
    expect(sessionNeedsStop(baseUrl, rootID)).toBe(false);
    expect(requests.filter(request => /^GET .*\/(form|permission)$/.test(request)).sort()).toEqual(
      ids.flatMap(id => ["form", "permission"].map(resource => `GET /opencode2/api/session/${id}/${resource}`)).sort(),
    );
    expect(requests).not.toContain("GET /opencode2/api/session");
    expect(requests).not.toContain("GET /opencode2/api/form");
    expect(rejected.sort()).toEqual([
      `form_${rootID}`, `form_${childID}`, `perm_${rootID}`, ...(childPermissionStatus === 200 ? [`perm_${childID}`] : []),
    ].sort());
  } finally {
    server.stop(true);
  }
});
