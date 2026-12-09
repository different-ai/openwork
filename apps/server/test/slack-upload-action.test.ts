import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative } from "node:path";
import { test } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { ApiError } from "../src/errors.js";
import { callOpenWorkCloudUploadAction, type CloudUploadDependencies } from "../src/extensions/cloud-uploads.js";
import type { ServerConfig } from "../src/types.js";

const channelId = "C0TESTCHAN1";
const threadTs = "1700000000.000100";
const connectionId = "emc_abc123";
const maxBytes = 4 * 1024 * 1024;
const authorization = "Bearer test-not-real";
const readCloudMcp = async () => ({
  url: "https://cloud.example.test/mcp/agent",
  headers: { Authorization: authorization },
});

function sha256(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

function pngChunk(type: string, data: Uint8Array) {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.byteLength);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

function png(red: number) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(Buffer.from([0, red, 90, 220]))),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "slack-upload-action-")));
  const cleanup = () => rm(root, { recursive: true, force: true });
  try {
    await mkdir(join(root, "local-charts"));
    const files = await Promise.all([40, 90, 160, 220].map(async (red, index) => {
      const name = `chart-${index + 1}.png`;
      const path = join("local-charts", name);
      const bytes = png(red);
      await writeFile(join(root, path), bytes);
      return { name, path, bytes, sha256: sha256(bytes) };
    }));
    const config: ServerConfig = {
      host: "127.0.0.1", port: 0, token: "client", hostToken: "host",
      approval: { mode: "auto", timeoutMs: 1_000 }, corsOrigins: [], workspaces: [],
      authorizedRoots: [root], readOnly: false, startedAt: 0, tokenSource: "generated",
      hostTokenSource: "generated", logFormat: "json", logRequests: false,
    };
    const upload = (args: Record<string, unknown>, dependencies: CloudUploadDependencies) =>
      callOpenWorkCloudUploadAction(config, "slack_upload_files", args, { directory: root }, {
        approvedInChat: true, ...dependencies,
      });
    return { root, files, upload, [Symbol.asyncDispose]: cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

function recordingCloud(respond = () => Response.json({ ok: true, channelId })) {
  const requests: Request[] = [];
  const forms: FormData[] = [];
  const dependencies: CloudUploadDependencies = {
    readCloudMcp,
    fetchImpl: async (url, init) => {
      const request = new Request(url, init);
      requests.push(request);
      forms.push(await request.clone().formData());
      return respond();
    },
  };
  return { dependencies, requests, forms };
}

function apiError(status: number, code?: string, verify?: (error: ApiError) => void) {
  return (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, status);
    if (code !== undefined) assert.equal(error.code, code);
    verify?.(error);
    return true;
  };
}

function readPayload(form: FormData): unknown {
  const parts = form.getAll("payload");
  assert.equal(parts.length, 1);
  const payload = parts[0];
  if (typeof payload !== "string") assert.fail("The payload part must be text");
  return JSON.parse(payload);
}

test("Slack sends four PNGs in order with thread metadata and no workspace paths", async () => {
  await using f = await fixture();
  const initialComment = "Here are the charts.";
  const paths = f.files.map(file => file.path);
  const denResult = {
    ok: true, channelId, threadTs,
    files: f.files.map((file, index) => ({ id: `F0TESTFILE${index}`, name: file.name, size: file.bytes.length })),
  };
  const { dependencies, requests, forms } = recordingCloud(() => Response.json(denResult));
  assert.deepEqual(await f.upload({ channelId, threadTs, initialComment, paths }, dependencies), denResult);
  assert.equal(requests.length, 1);
  const [request] = requests;
  assert.equal(request.url, "https://cloud.example.test/v1/direct-uploads/slack/files");
  assert.equal(request.method, "POST");
  assert.equal(request.headers.get("authorization"), authorization);
  assert.match(request.headers.get("content-type") ?? "", /^multipart\/form-data; boundary=/);

  const [form] = forms;
  assert.deepEqual([...form.keys()].sort(), ["file", "file", "file", "file", "payload"]);
  assert.deepEqual(readPayload(form), { channelId, threadTs, initialComment });
  const received = await Promise.all(form.getAll("file").map(async file => {
    assert.ok(file instanceof File);
    return { name: file.name, type: file.type, sha256: sha256(new Uint8Array(await file.arrayBuffer())) };
  }));
  assert.deepEqual(received, f.files.map(file => ({ name: basename(file.path), type: "image/png", sha256: file.sha256 })));
  const wireBody = await request.text();
  assert.ok(!wireBody.includes(f.root));
  assert.ok(!wireBody.includes("local-charts"));
});

test("Slack omits optional fields for a channel-only upload", async () => {
  await using f = await fixture();
  const { dependencies, requests, forms } = recordingCloud();
  await f.upload({ channelId, paths: [f.files[0].path] }, dependencies);
  assert.equal(requests.length, 1);
  assert.equal(forms[0].getAll("file").length, 1);
  assert.deepEqual(readPayload(forms[0]), { channelId });
});

test("Slack forwards the selected connection", async () => {
  await using f = await fixture();
  const { dependencies, requests, forms } = recordingCloud();
  await f.upload({ channelId, paths: [f.files[0].path], connectionId }, dependencies);
  assert.equal(requests.length, 1);
  assert.deepEqual(readPayload(forms[0]), { channelId, connectionId });
});

test("Slack rejects files that are not non-empty files inside the authorized workspace", async t => {
  await using f = await fixture();
  const outside = await realpath(await mkdtemp(join(tmpdir(), "slack-upload-outside-")));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const target = join(outside, "outside.png");
  await writeFile(target, f.files[0].bytes);
  await symlink(target, join(f.root, "linked.png"));
  await writeFile(join(f.root, "empty.png"), "");

  for (const [label, path] of [
    ["outside absolute path", target],
    ["parent traversal", relative(f.root, target)],
    ["outside symlink", "linked.png"],
    ["missing file", "missing.png"],
    ["directory", "local-charts"],
  ]) {
    await t.test(label, async () => {
      const { dependencies, requests } = recordingCloud();
      await assert.rejects(f.upload({ channelId, paths: [path] }, dependencies), apiError(404, "file_not_found", error => {
        assert.equal(error.message, "File was not found inside an authorized workspace root.");
        assert.deepEqual(error.details, { path });
      }));
      assert.equal(requests.length, 0);
    });
  }
  await t.test("empty file", async () => {
    const { dependencies, requests } = recordingCloud();
    await assert.rejects(f.upload({ channelId, paths: ["empty.png"] }, dependencies), apiError(413, "file_too_large"));
    assert.equal(requests.length, 0);
  });
});

test("Slack rejects invalid arguments before any request", async t => {
  await using f = await fixture();
  const paths = [f.files[0].path];
  const valid = { channelId, paths };
  const cases: Record<string, Record<string, unknown>> = {
    "invalid connection": { ...valid, connectionId: "slack" },
    "too many files": { channelId, paths: Array.from({ length: 11 }, (_, i) => `file-${i}.png`) },
    "no files": { channelId, paths: [] },
    "missing destination": { paths },
    "channel hashtag": { ...valid, channelId: "#general" },
    "channel name": { ...valid, channelId: "general" },
    "invalid thread": { ...valid, threadTs: "abc" },
    "extra URL argument": { ...valid, url: "https://example.com/x.png" },
    "duplicate path": { channelId, paths: [paths[0], paths[0]] },
  };
  for (const [label, args] of Object.entries(cases)) {
    await t.test(label, async () => {
      const { dependencies, requests } = recordingCloud();
      await assert.rejects(f.upload(args, dependencies), apiError(400));
      assert.equal(requests.length, 0);
    });
  }
});

test("Slack rejects aggregate bytes over 4 MiB without sending any files", async () => {
  await using f = await fixture();
  await writeFile(join(f.root, "large.bin"), Buffer.alloc(maxBytes));
  const { dependencies, requests } = recordingCloud();
  await assert.rejects(f.upload({ channelId, paths: ["large.bin", f.files[0].path] }, dependencies), apiError(413, "files_too_large"));
  assert.equal(requests.length, 0);
});

test("Slack reports a disabled rollout without saying an upload occurred", async () => {
  await using f = await fixture();
  const { dependencies, requests } = recordingCloud(() => Response.json({ error: "feature_disabled" }, { status: 404 }));
  await assert.rejects(f.upload({ channelId, paths: [f.files[0].path] }, dependencies), error => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.code, "slack_uploads_unavailable");
    assert.match(error.message, /nothing was uploaded/i);
    return true;
  });
  assert.equal(requests.length, 1);
});

test("Slack preserves Den's uncertain-outcome warning and never retries", async () => {
  await using f = await fixture();
  const message = "Slack did not confirm the upload. The files may already be in the channel. Check Slack before trying again.";
  const { dependencies, requests } = recordingCloud(() => Response.json({
    error: "slack_api_error", message, outcome: "unknown", retryable: false,
  }, { status: 502 }));
  await assert.rejects(f.upload({ channelId, paths: [f.files[0].path] }, dependencies), apiError(502, undefined, error => {
    assert.equal(error.message, message);
  }));
  assert.equal(requests.length, 1);
});

test("Slack sends nothing if OpenWork Cloud is not connected", async () => {
  await using f = await fixture();
  const { dependencies, requests } = recordingCloud();
  await assert.rejects(f.upload({ channelId, paths: [f.files[0].path] }, {
    ...dependencies, readCloudMcp: async () => null,
  }), apiError(409, "cloud_not_connected"));
  assert.equal(requests.length, 0);
});

test("Slack sends nothing if stopped before dispatch", async () => {
  await using f = await fixture();
  const { dependencies, requests } = recordingCloud();
  await assert.rejects(f.upload({ channelId, paths: [f.files[0].path] }, {
    ...dependencies, signal: AbortSignal.abort(),
  }));
  assert.equal(requests.length, 0);
});

test("Slack refuses a call that did not come from an approved chat request before touching files", async () => {
  await using f = await fixture();
  const { dependencies, requests } = recordingCloud();
  await assert.rejects(
    f.upload({ channelId, paths: ["missing-file.png"] }, { ...dependencies, approvedInChat: false }),
    apiError(403, "file_send_approval_required", error => assert.match(error.message, /Nothing was uploaded to Slack/)),
  );
  assert.equal(requests.length, 0);
});

test("Slack treats an unexpected OpenWork Cloud failure as an unconfirmed upload", async () => {
  await using f = await fixture();
  const { dependencies, requests } = recordingCloud(() => Response.json({ error: "internal_server_error" }, { status: 500 }));
  await assert.rejects(f.upload({ channelId, paths: [f.files[0].path] }, dependencies), apiError(502, "slack_upload_unconfirmed", error => {
    assert.match(error.message, /may already be in Slack/);
  }));
  assert.equal(requests.length, 1);
});
