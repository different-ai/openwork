import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { googleWorkspaceCloudRequired, type ConnectSnapshot } from "../src/connect-state.js";
import { EnvService } from "../src/env-file.js";
import { prepareDriveUploadFile } from "../src/extensions/approved-drive-upload.js";
import { OPENWORK_CLOUD_UPLOAD_ACTIONS } from "../src/extensions/cloud-uploads.js";
import {
  callExperimentalExtensionAction,
  createExperimentalExtensionActions,
  listExperimentalExtensionActions,
  type ExtensionActionContribution,
} from "../src/extensions/index.js";
import { OPENAI_IMAGE_GENERATION_EXTENSION_ACTIONS } from "../src/extensions/openai-image-generation.js";
import type { ServerConfig } from "../src/types.js";

const config: ServerConfig = {
  host: "127.0.0.1", port: 0, token: "fixture-client", hostToken: "fixture-host",
  approval: { mode: "auto", timeoutMs: 1_000 }, corsOrigins: [], workspaces: [], authorizedRoots: [],
  readOnly: false, startedAt: 0, tokenSource: "generated", hostTokenSource: "generated",
  logFormat: "json", logRequests: false,
};
const env = new EnvService();
env.list = async () => [{ key: "OPENWORK_OPENAI_IMAGE_API_KEY", value: "fixture-only", updatedAt: 0 }];
const defaults = [...OPENAI_IMAGE_GENERATION_EXTENSION_ACTIONS, ...OPENWORK_CLOUD_UPLOAD_ACTIONS];
const descriptor = {
  extensionId: "fixture", action: "status", title: "Fixture status", description: "Read a fixture value.",
  inputSchema: { type: "object", properties: { name: { type: "string" } } },
};
const contribution: ExtensionActionContribution = {
  version: 1, ...descriptor, handle: ({ args }) => ({ ok: true, name: args.name }),
};

test("default actions retain their order, schemas, filtering, image status and retired Google response", async () => {
  assert.deepEqual(listExperimentalExtensionActions(""), defaults);
  assert.deepEqual(listExperimentalExtensionActions(" openwork-cloud-uploads "), OPENWORK_CLOUD_UPLOAD_ACTIONS);
  assert.deepEqual(listExperimentalExtensionActions("google-workspace"), []);
  const context = { workspaceId: "fixture" };
  assert.deepEqual(await callExperimentalExtensionAction(config, env, {
    extensionId: " openai-image-generation ", action: " status ", context,
  }), {
    ok: true, extensionId: "openai-image-generation", action: "status", context,
    result: { configured: true, connected: true, model: "gpt-image-2", error: null },
  });
  assert.deepEqual(await callExperimentalExtensionAction(config, env, {
    extensionId: "google-workspace", action: "status",
  }), googleWorkspaceCloudRequired(null));
});

test("only host approvals reach the corresponding built-in upload", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "extension-action-"));
  const path = join(root, "fixture.txt");
  await writeFile(path, "fixture");
  const file = await prepareDriveUploadFile(config, { path, folderId: "approved" }, {});
  t.after(async () => {
    await file.close();
    await rm(root, { recursive: true, force: true });
  });
  const { call } = createExperimentalExtensionActions([contribution]);
  const extensionId = "openwork-cloud-uploads";
  const slack = { extensionId, action: "slack_upload_files", approvedInChat: true, context: { approvedInChat: true } };
  await assert.rejects(call(config, env, slack, undefined, undefined, file), {
    status: 403, code: "file_send_approval_required",
  });
  await assert.rejects(call(config, env, slack, undefined, undefined, undefined, true), {
    status: 400, code: "invalid_payload", message: /channelId/,
  });
  await assert.rejects(call(config, env, {
    extensionId, action: "drive_upload_file", args: { ...file.args, folderId: "different" },
  }, undefined, undefined, file, true), { status: 403, code: "upload_approval_mismatch" });
});

test("each server snapshots its catalog and dispatches only caller data and the signal to contributions", async () => {
  const calls: unknown[][] = [];
  const addition = {
    ...contribution, inputSchema: structuredClone(descriptor.inputSchema), privateSetting: "operator-only",
    handle(...params: Parameters<ExtensionActionContribution["handle"]>) {
      calls.push(params);
      return { ok: true, name: params[0].args.name };
    },
  };
  const actions = createExperimentalExtensionActions([addition]);
  addition.inputSchema.properties.name.type = "number";
  addition.handle = () => assert.fail("handler changed after registration");
  const listed = actions.list("fixture");
  assert.deepEqual(listed, [descriptor]);
  listed[0].inputSchema.properties = { name: { type: "number" } };
  listed[0].action = "changed";
  assert.deepEqual(actions.list(""), [...defaults, descriptor]);
  assert.deepEqual(listExperimentalExtensionActions("fixture"), []);
  assert.equal(actions.has("fixture", "status"), true);
  assert.equal(actions.has("fixture", "image_generate"), false);
  assert.equal(actions.has("openai-image-generation", "status"), true);

  const snapshot: ConnectSnapshot = {
    status: "available", connectEnabled: true, connectCatalogEnabled: true, cloudMcpPresent: true,
    cloudHealth: null, workspace: { resolution: "resolved", id: "fixture", directory: "/fixture" },
  };
  const signal = new AbortController().signal;
  const input = { extensionId: "fixture", action: "status", args: { name: "sample" }, context: { sessionId: "one" } };
  const result = await actions.call(config, env, { ...input, extra: "ignored" }, snapshot, signal, undefined, true);
  assert.deepEqual(result, { ok: true, name: "sample" });
  assert.deepEqual(calls, [[{ ...input, signal }]]);
  await assert.rejects(callExperimentalExtensionAction(config, env, input), { status: 404, code: "extension_action_not_found" });
});

test("registration rejects duplicate pairs, protected actions, retired namespaces and malformed descriptors", () => {
  for (const existing of defaults) {
    assert.throws(() => createExperimentalExtensionActions([{ ...contribution, ...existing }]), /Duplicate binding/);
  }
  assert.throws(() => createExperimentalExtensionActions([contribution, { ...contribution, title: "Another" }]), /Duplicate binding/);
  assert.throws(() => createExperimentalExtensionActions([{ ...contribution, extensionId: "google-workspace" }]), /retired/);
  for (const invalid of [{ action: "" }, { extensionId: " fixture" }, { title: " " }, { inputSchema: { type: "string" } }]) {
    assert.throws(() => createExperimentalExtensionActions([{ ...contribution, ...invalid }]), /Invalid extension action/);
  }
});

test("malformed, unknown and canceled requests never enter a handler", async () => {
  let calls = 0;
  const { call } = createExperimentalExtensionActions([{ ...contribution, handle: () => ({ calls: ++calls }) }]);
  await assert.rejects(call({ ...config, readOnly: true }, env, { extensionId: "fixture", action: "status" }), {
    status: 403, code: "read_only",
  });
  for (const input of [null, [], { action: "status" }, { extensionId: "fixture", action: " " }, { extensionId: 1, action: "status" }]) {
    await assert.rejects(call(config, env, input), { status: 400, code: "invalid_payload" });
  }
  await assert.rejects(call(config, env, { extensionId: "fixture", action: "image_generate" }), {
    status: 404, code: "extension_action_not_found",
  });
  const aborted = AbortSignal.abort(new Error("private reason"));
  for (const extensionId of ["fixture", "openai-image-generation"]) {
    await assert.rejects(call(config, env, { extensionId, action: "status" }, undefined, aborted), {
      status: 499, code: "request_aborted", message: "Request was canceled",
    });
  }
  assert.equal(calls, 0);
});

test("a canceled contribution cannot report success or expose a handler error", async () => {
  const controller = new AbortController();
  const { call } = createExperimentalExtensionActions([
    { ...contribution, handle: async () => { controller.abort(); return { ok: true }; } },
    { ...contribution, action: "fail", handle: () => { throw new Error("operator-only detail"); } },
  ]);
  await assert.rejects(call(config, env, { extensionId: "fixture", action: "status" }, undefined, controller.signal), {
    status: 499, code: "request_aborted",
  });
  await assert.rejects(call(config, env, { extensionId: "fixture", action: "fail" }), {
    status: 500, code: "extension_action_failed", message: "Extension action failed", details: undefined,
  });
});
