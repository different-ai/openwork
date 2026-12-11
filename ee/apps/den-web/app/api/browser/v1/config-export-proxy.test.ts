import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { GET } from "./[...path]/route";

test("Config export notices and download headers survive the browser proxy", async (context) => {
  const upstream = "http://127.0.0.1:18790";
  const previous = process.env.DEN_API_BASE;
  process.env.DEN_API_BASE = upstream;
  context.after(() => {
    if (previous === undefined) delete process.env.DEN_API_BASE;
    else process.env.DEN_API_BASE = previous;
  });

  const noticeHeader = "X-Config-Automations-Omitted";
  const path = "/v1/config-blobs/export";
  const fullExport = { scope: ["settings.general", "members.automations"] };
  const partialExport = { scope: ["settings.general"] };
  const zipFixture = new Uint8Array([0x50, 0x4b, 0x05, 0x06]);
  let reason: string | null = null;
  let zip = false;
  let refused = false;
  const fileLimitError = { error: "export_too_large", message: "Desktop Automations exceed the Config file limit and cannot be exported in one file." };

  context.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    assert.equal(url, `${upstream}${path}${zip ? "?format=zip" : refused ? "?areas=members.automations" : ""}`);
    if (refused) return Response.json(fileLimitError, { status: 413 });
    const headers = new Headers({
      "content-type": zip ? "application/zip" : "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="openwork-config.${zip ? "zip" : "json"}"`,
      "access-control-expose-headers": `Content-Disposition, ${noticeHeader}, X-Internal-Debug`,
      "x-internal-debug": "not public",
    });
    if (reason) headers.set(noticeHeader, reason);
    return new Response(zip ? zipFixture : JSON.stringify(reason ? partialExport : fullExport), { headers });
  });

  const download = (query = "") => GET(new NextRequest(`http://localhost:3005/api/browser${path}${query}`));
  for (reason of ["size", "permission", "token-scope", null]) {
    const response = await download();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get(noticeHeader), reason);
    assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
    assert.equal(response.headers.get("content-disposition"), 'attachment; filename="openwork-config.json"');
    assert.equal(response.headers.get("access-control-expose-headers"), `Content-Disposition, ${noticeHeader}`);
    assert.equal(response.headers.get("x-internal-debug"), null);
    assert.deepEqual(await response.json(), reason ? partialExport : fullExport);
  }

  zip = true;
  reason = "size";
  const archive = await download("?format=zip");
  assert.equal(archive.status, 200);
  assert.equal(archive.headers.get(noticeHeader), "size");
  assert.equal(archive.headers.get("content-type"), "application/zip");
  assert.equal(archive.headers.get("content-disposition"), 'attachment; filename="openwork-config.zip"');
  assert.deepEqual(new Uint8Array(await archive.arrayBuffer()), zipFixture);

  zip = false;
  refused = true;
  const error = await download("?areas=members.automations");
  assert.equal(error.status, 413);
  assert.equal(error.headers.get("content-disposition"), null);
  assert.deepEqual(await error.json(), fileLimitError);
});
