import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError, EngineV2NotRunningBeforeForward, SESSION_CREATE_ADMISSION_HEADER, formatError, sessionCreateAdmissionHeaders } from "../src/errors.js";
import { sanitizeForwardedSessionCreateAdmission } from "../src/server-fetch.js";

const createPath = "/opencode2/api/session";

test("only a workspace engine rejection before forwarding marks a create as not admitted", () => {
  const beforeForward = new EngineV2NotRunningBeforeForward("Engine restarting");
  assert.equal(beforeForward.status, 503);
  assert.equal(formatError(beforeForward).code, "engine_v2_preview_not_running");
  assert.deepEqual(sessionCreateAdmissionHeaders("POST", createPath, beforeForward), { [SESSION_CREATE_ADMISSION_HEADER]: "not-admitted" });
  assert.deepEqual(sessionCreateAdmissionHeaders("GET", createPath, beforeForward), {});
  assert.deepEqual(sessionCreateAdmissionHeaders("POST", `${createPath}/ses_one/prompt`, beforeForward), {});
  assert.deepEqual(sessionCreateAdmissionHeaders("POST", createPath, new ApiError(503, beforeForward.code, "Unproven origin")), {});
});

test("an engine response cannot supply the proxy's admission marker", async () => {
  const body = { code: "engine_v2_preview_not_running" };
  const raw = Response.json(body, { status: 503, headers: { [SESSION_CREATE_ADMISSION_HEADER]: "not-admitted" } });
  const forwarded = sanitizeForwardedSessionCreateAdmission(raw);
  assert.equal(forwarded.status, 503);
  assert.equal(forwarded.headers.get(SESSION_CREATE_ADMISSION_HEADER), null);
  assert.deepEqual(await forwarded.json(), body);
  const unmarked = Response.json(body, { status: 503 });
  assert.equal(sanitizeForwardedSessionCreateAdmission(unmarked), unmarked);
});
