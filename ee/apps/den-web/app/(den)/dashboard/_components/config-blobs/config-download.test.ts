import assert from "node:assert/strict";
import { test } from "node:test";
import { configBlobPaths, createConfigDownload } from "./config-blobs-data";

test("config downloads save files with or without an export notice callback", async (t) => {
  const requests: string[] = [];
  const saved: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    requests.push(input instanceof Request ? input.url : String(input));
    return new Response("{}", { headers: { "X-Config-Automations-Omitted": "limit" } });
  });
  const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "document", previous);
    else Reflect.deleteProperty(globalThis, "document");
  });
  Object.defineProperty(globalThis, "document", { configurable: true, value: {
    body: { appendChild() {} },
    createElement: () => ({ download: "", click() { saved.push(this.download); }, remove() {} }),
  } });
  const download = createConfigDownload("org", async (_, action) => action());
  const snapshot = configBlobPaths.beforeSnapshot("change");
  const skills = "/v1/me/personal-skills/export";
  await download(snapshot, "before.json", "Download failed");
  await download(skills, "skills.json", "Download failed");
  assert.deepEqual(saved, ["before.json", "skills.json"]);
  const notify = t.mock.fn();
  const path = configBlobPaths.export(null);
  await download(path, "config.json", "Download failed", notify);
  assert.deepEqual(saved, ["before.json", "skills.json", "config.json"]);
  assert.deepEqual(requests.map((url) => url.slice(url.indexOf("/v1/"))), [snapshot, skills, path]);
  assert.deepEqual(notify.mock.calls.map((call) => call.arguments), [[{ fileName: "config.json", omission: "limit" }]]);
});
