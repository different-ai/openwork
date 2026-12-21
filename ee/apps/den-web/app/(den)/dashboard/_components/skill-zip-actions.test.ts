import assert from "node:assert/strict";
import test from "node:test";
import { installDashboardHost } from "../../_lib/dashboard-host";
import { fetchSkillZip, sendSkillZip } from "./skill-zip-actions";

const bytes = new Uint8Array([80, 75, 0, 255]);
const upload = "/v1/plugins/skill-zip";
const download = "/v1/config-objects/skill%20id/skill-zip";

async function roundTrip() {
  const form = new FormData();
  form.set("file", new File([bytes], "skill.zip", { type: "application/zip" }));
  assert.deepEqual((await sendSkillZip(form)).payload, { item: { id: "created" } });
  const archive = await fetchSkillZip("skill id");
  assert.deepEqual(new Uint8Array(await archive.arrayBuffer()), bytes);
}

async function transfer(path: string, init: RequestInit) {
  const headers = new Headers(init.headers);
  if (path === upload) {
    assert.equal(init.method, "POST");
    assert.equal(headers.has("Content-Type"), false);
    assert.ok(init.body instanceof FormData);
    const file = init.body.get("file");
    assert.ok(file instanceof File);
    assert.equal(file.name, "skill.zip");
    assert.deepEqual(new Uint8Array(await file.arrayBuffer()), bytes);
    return Response.json({ item: { id: "created" } }, { status: 201 });
  }
  assert.equal(path, download);
  assert.equal(init.method ?? "GET", "GET");
  assert.equal(headers.get("Accept"), "application/zip");
  return new Response(bytes);
}

test("standalone Den uses public ZIP tickets when available and falls back for null URLs", async t => {
  for (const direct of [true, false]) {
    const origin = "https://transfer.example.test";
    const calls: string[] = [];
    const mock = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
      const { pathname, origin: target } = new URL(url, "https://den.example.test");
      calls.push(pathname);
      if (pathname.endsWith("-ticket")) {
        return Response.json({ ticket: "test", uploadUrl: direct ? origin + upload : null, downloadUrl: direct ? origin + download : null });
      }
      assert.equal(target === origin, direct);
      assert.equal(new Headers(init.headers).get("Authorization"), direct ? "Bearer test" : null);
      if (direct) assert.equal(init.credentials, "omit");
      return transfer(pathname, init);
    });
    await roundTrip();
    assert.deepEqual(calls, [upload + "/upload-ticket", upload, download + "/download-ticket", download]);
    mock.mock.restore();
  }
});

test("embedded ZIP transfers stay relative and authenticated by the host, without tickets or retries", async t => {
  const calls: string[] = [];
  t.after(installDashboardHost({
    organizationId: "org", scopeKey: "visit",
    location: () => new URL("https://den.example.test/dashboard"),
    navigate: () => assert.fail(),
    request: (path, init, timeout) => {
      calls.push(path);
      assert.equal(timeout, 120_000);
      assert.equal(new Headers(init.headers).has("Authorization"), false);
      return transfer(path, init);
    },
  }));
  await roundTrip();
  assert.deepEqual(calls, [upload, download]);
});

test("the host can cancel a ZIP upload without replay", async t => {
  let calls = 0;
  const canceled = new DOMException("Canceled", "AbortError");
  t.after(installDashboardHost({
    organizationId: "org", scopeKey: "visit",
    location: () => new URL("https://den.example.test/dashboard"),
    navigate: () => assert.fail(),
    request: async path => {
      calls++;
      assert.equal(path, upload);
      throw canceled;
    },
  }));
  await assert.rejects(sendSkillZip(new FormData()), canceled);
  assert.equal(calls, 1);
});
