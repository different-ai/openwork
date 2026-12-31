import assert from "node:assert/strict";
import { test } from "node:test";
import { GATEWAY_USAGE_LIMIT_ERROR_CODE } from "@openwork/types/den/gateway-usage-limits";
import { AutoAccessRejected } from "@/app/lib/inference-access";
import { AttachmentUploadError } from "./attachment-upload-error";
import { firstSubmitErrorDetail, firstSubmitErrorReason } from "./first-submit-error";

const accessWalls = [
  { state: "update", code: "desktop_update_required", minimumVersion: "0.18.0" },
  { state: "unavailable", code: "anonymous_unavailable" },
  { state: "limit", code: "anonymous_limit_exceeded", resetsAt: "2026-12-28T00:00:00.000Z" },
  { state: "not_offered", code: "free_not_enrolled" },
] as const;

test("first-submit detail distinguishes Auto access walls without changing the coarse policy reason", () => {
  for (const wall of accessWalls) {
    assert.equal(firstSubmitErrorDetail(wall), wall.code);
    assert.equal(firstSubmitErrorDetail(new AutoAccessRejected(wall)), wall.code);
    assert.equal(firstSubmitErrorReason(wall, "policy"), "policy");
  }
});

test("a new access code keeps its validated state without exposing the code or message", () => {
  for (const [state, detail] of [
    ["limit", "auto_access_limit"],
    ["unavailable", "auto_access_unavailable"],
    ["not_offered", "free_not_offered"],
    ["sync", "model_sync_pending"],
    ["update", "desktop_update_required"],
  ] as const) {
    const wall = { state, code: "private unknown code", message: "/private/account" };
    assert.equal(firstSubmitErrorDetail(wall), detail);
    assert.equal(firstSubmitErrorDetail(new AutoAccessRejected(wall)), detail);
    assert.equal(firstSubmitErrorDetail({ ...wall, code: undefined }), detail);
  }
  assert.equal(firstSubmitErrorDetail({ state: "unrecognized", code: "private" }), "unknown");
});

test("gateway usage blocks stay distinct from temporary provider throttling", () => {
  const error = { name: "APIError", data: { statusCode: 429, message: GATEWAY_USAGE_LIMIT_ERROR_CODE } };
  assert.equal(firstSubmitErrorReason(error), "policy");
  assert.equal(firstSubmitErrorDetail(error), "gateway_usage_limit");
  const busy = { name: "APIError", data: { statusCode: 429, message: "Too many requests" } };
  assert.equal(firstSubmitErrorReason(busy), "runtime");
  assert.equal(firstSubmitErrorDetail(busy), "rate_limited");
});

test("first-submit detail never emits an arbitrary code or message", () => {
  const message = "raw diagnostic /private/path test@example.org";
  assert.equal(firstSubmitErrorDetail({ code: "untrusted_name", message }), "unknown");
  assert.equal(firstSubmitErrorDetail({ data: { code: "untrusted_name", message } }), "unknown");
  assert.equal(firstSubmitErrorDetail(new Error(message)), "unknown");
});

test("first-submit coarse reasons still classify known failures and honor the caller fallback", () => {
  assert.equal(firstSubmitErrorReason(new AttachmentUploadError("Upload failed")), "attachment");
  assert.equal(firstSubmitErrorReason({ name: "APIError", data: { statusCode: 401 } }), "auth");
  assert.equal(firstSubmitErrorReason(new Error("getaddrinfo ENOTFOUND provider.example.org")), "network");
  const unknown = new Error("Unexpected failure");
  assert.equal(firstSubmitErrorReason(unknown), "runtime");
  assert.equal(firstSubmitErrorReason(unknown, "attachment"), "attachment");
});

test("provider payment blocks keep the billing detail without raw account text", () => {
  const error = { name: "APIError", data: { statusCode: 402, message: "Private account details" } };
  assert.equal(firstSubmitErrorReason(error), "policy");
  assert.equal(firstSubmitErrorDetail(error), "provider_payment_required");
});

test("a rejected provider request keeps the first submit detail", () => {
  for (const statusCode of [400, 413]) {
    const error = { name: "APIError", data: { statusCode } };
    assert.equal(firstSubmitErrorDetail(error), "request_rejected");
    assert.equal(firstSubmitErrorReason(error), "model");
  }
});
