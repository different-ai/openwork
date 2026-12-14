import { afterEach, expect, spyOn, test } from "bun:test";
import { createClient } from "../src/app/lib/opencode";
import { interruptSessionTurn } from "../src/app/lib/opencode-interruption";
import { createClientV2 } from "../src/app/lib/opencode-v2-adapter";
import { settleStoppedSessionQuestions } from "../src/react-app/domains/session/sync/session-question-dismissal";
import { questionKey } from "../src/react-app/domains/session/sync/session-sync";
import { getReactQueryClient } from "../src/react-app/infra/query-client";

const workspaceId = "ws_stop_questions";
const sessionID = "ses_stopped";
const other = "ses_other";
const directory = "/fixture/workspace";
const cached = { id: "que_stopped", sessionID, questions: [{ header: "Format", question: "Which format?", options: [] }], receivedAt: 1 };
const cacheKey = questionKey(workspaceId, sessionID);
const settledKey = [...cacheKey, "settled"];
const unrelated = { ...cached, id: "que_other", sessionID: other };
const form = { id: cached.id, sessionID, metadata: { kind: "question" }, fields: [{ key: "format", title: "Which format?", type: "string" }] };
const originalFetch = globalThis.fetch;
const cache = getReactQueryClient();

afterEach(() => {
  globalThis.fetch = originalFetch;
  cache.removeQueries({ queryKey: cacheKey });
  cache.removeQueries({ queryKey: questionKey(workspaceId, other) });
});

for (const v2 of [false, true]) {
  const scenarios = ["gone", "list fails", "new ask during list"];
  if (v2) scenarios.push("final list fails", "still pending", "removed during reject");
  for (const scenario of scenarios) {
    test(`${v2 ? "v2" : "v1"} Stop reconciles the local question without removal events: ${scenario}`, async () => {
      const baseUrl = `http://fixture.invalid/opencode${v2 ? "2" : ""}`;
      const basePath = new URL(baseUrl).pathname + (v2 ? "/api" : "");
      const sessionPath = `${basePath}/session/${sessionID}`;
      const listPath = v2 ? `${sessionPath}/form` : `${basePath}/question`;
      const requests: string[] = [];
      let pending = true;
      let reads = 0;
      const snapshotTaken = Promise.withResolvers<void>();
      const releaseSnapshot = Promise.withResolvers<void>();
      const newAskDuringList = scenario === "new ask during list";
      const now = newAskDuringList ? spyOn(Date, "now").mockReturnValue(2) : undefined;
      const old = newAskDuringList && v2 ? { ...cached, receivedAt: 2 } : cached;
      globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const request = new Request(input, init);
        const path = new URL(request.url).pathname;
        requests.push(`${request.method} ${path}`);
        if (path === `${basePath}/info`) return Response.json({ version: "2.4.3" });
        if (path === `${basePath}/path`) return Response.json({ directory });
        if (path === sessionPath) return Response.json(v2 ? { id: sessionID, location: { directory } } : { id: sessionID, directory });
        if (path === `${sessionPath}/message`) return Response.json([]);
        if (path === `${sessionPath}/${v2 ? "interrupt" : "abort"}`) {
          if (!v2) pending = false; // The v1 engine silently forgets the question on abort.
          return Response.json(v2 ? { interrupted: true } : true);
        }
        if (path === `${basePath}/session/${v2 ? "active" : "status"}`) return Response.json({});
        if (path === `${v2 ? sessionPath : basePath}/permission`) return Response.json([]);
        if (path === listPath && request.method === "GET") {
          reads++;
          if (scenario === "list fails" || (scenario === "final list fails" && reads > 1)) return new Response(null, { status: 503 });
          const response = Response.json(v2 ? (pending ? [form] : []) : (pending ? [cached, unrelated] : [unrelated]));
          if (newAskDuringList && !pending) {
            snapshotTaken.resolve();
            await releaseSnapshot.promise;
          }
          return response;
        }
        if (path === `${listPath}/${cached.id}` && request.method === "DELETE") {
          pending = scenario === "still pending";
          if (newAskDuringList) now?.mockReturnValue(3);
          if (scenario === "still pending" || scenario === "removed during reject" || newAskDuringList) return new Response(null, { status: 404 });
          return new Response(null, { status: 204 });
        }
        throw new Error(`Unexpected request: ${request.method} ${path}`);
      }, { preconnect: originalFetch.preconnect });
      cache.setQueryData(cacheKey, [old]);
      cache.setQueryData(questionKey(workspaceId, other), [unrelated]);
      const client = v2 ? createClientV2(baseUrl, directory, {}) : createClient(baseUrl, directory);
      const newer = { ...cached, id: "que_newer", receivedAt: 4 };
      try {
        const stopped = interruptSessionTurn(baseUrl, client, sessionID, directory, {
          onStoppedQuestions: (id, rejected, remaining, snapshotStartedAt) =>
            settleStoppedSessionQuestions(workspaceId, id, rejected, remaining, snapshotStartedAt),
        });
        if (newAskDuringList) {
          await Promise.race([snapshotTaken.promise, stopped]);
          now?.mockReturnValue(newer.receivedAt);
          cache.setQueryData(cacheKey, [old, newer]);
          now?.mockReturnValue(newer.receivedAt + 1);
          releaseSnapshot.resolve();
        }
        await stopped;
      } finally {
        now?.mockRestore();
      }
      if (newAskDuringList) {
        expect(cache.getQueryData(cacheKey)).toEqual([newer]);
        expect(cache.getQueryData(settledKey)).toEqual([cached.id]);
      } else {
        expect(cache.getQueryData(cacheKey)).toEqual(scenario === "gone" || scenario === "removed during reject" ? [] : [cached]);
      }
      expect(cache.getQueryData(questionKey(workspaceId, other))).toEqual([unrelated]);
      expect(reads).toBe(v2 && scenario !== "list fails" ? 2 : 1);
      expect(requests.includes(`DELETE ${listPath}/${cached.id}`)).toBe(v2 && scenario !== "list fails");
    });
  }
}
