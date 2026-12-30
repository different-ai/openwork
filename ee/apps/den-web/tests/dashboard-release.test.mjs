import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, writeFile, mkdir, rm, readFile } from "node:fs/promises";
import { dashboardRelease } from "../next-config-dashboard.cjs";
import { publish, review } from "../../../../packages/module-host/source/build.mjs";

test("the dashboard requires a separate approval and stages only the pinned client", async t => {
  const root = await mkdtemp(join(tmpdir(), "den-dashboard-review-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const directory = join(root, "release");
  await mkdir(join(root, "source"));
  await writeFile(join(root, "source/openwork.json"), JSON.stringify({ name: "Help", client: "help.ts", server: "support.ts" }));
  await writeFile(join(root, "source/help.ts"), 'export const dashboard = { docs: { label: "Help center" } }');
  await writeFile(join(root, "source/support.ts"), 'export default { example: () => "server material" }');
  const definition = join(root, "deployment.json");
  await writeFile(definition, JSON.stringify({
    organizationId: "signed-in", apps: [{ id: "desk", name: "Dashboard", version: "1.0.0", modules: ["source"] }],
    services: ["source"],
  }));
  const result = await review(definition);
  await publish(result, result.digest, directory);
  const env = { OPENWORK_DASHBOARD_RELEASE: directory, OPENWORK_DASHBOARD_APP: "desk", OPENWORK_DASHBOARD_DIGEST: result.digest };
  assert.equal(dashboardRelease({ OPENWORK_UI_RELEASE: directory, OPENWORK_UI_DIGEST: result.digest }, root).digest, "");
  assert.throws(() => dashboardRelease({ ...env, OPENWORK_DASHBOARD_DIGEST: "" }, root));
  assert.throws(() => dashboardRelease({ ...env, OPENWORK_DASHBOARD_APP: "field" }, root));
  const active = dashboardRelease(env, root);
  assert.equal(active.organizationId, "signed-in");
  assert.deepEqual(dashboardRelease(env, root), active);
  const staged = join(root, active.file);
  const bundle = await readFile(staged, "utf8");
  assert.match(bundle, /Help center/);
  assert.doesNotMatch(bundle, /server material/);
  await writeFile(staged, "drift");
  assert.throws(() => dashboardRelease(env, root), /staged dashboard/);
  await writeFile(join(directory, "client.mjs"), "drift");
  assert.throws(() => dashboardRelease(env, root), /changed after review/);
});
