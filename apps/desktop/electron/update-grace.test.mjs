import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createUpdateGraceStore, UPDATE_GRACE_FILENAME } from "./update-grace.mjs";
import { createUpdatePolicyReader } from "./update-policy.mjs";
import { sandboxFeatureDenOrigin } from "./runtime.mjs";

const origin = "https://den.example.test";
const apiOrigin = "https://api.den.example.test";
const buildEpoch = new Date(2_000_000_000_000).toISOString();
const legacy = { activatedAt: new Date(Date.parse(buildEpoch) - 1).toISOString(), denBaseUrl: origin };
const fresh = { ...legacy, activatedAt: new Date(Date.parse(buildEpoch) + 1).toISOString() };

async function setup(t) {
  const directory = await mkdtemp(join(tmpdir(), "openwork-update-grace-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return join(directory, UPDATE_GRACE_FILENAME);
}

for (const activation of [undefined, fresh, { ...legacy, activatedAt: "invalid" }, { ...legacy, denBaseUrl: "https://other.example.test" }]) {
  test(`no grace for missing, fresh or untrusted evidence: ${JSON.stringify(activation)}`, async t => {
    const file = await setup(t);
    await createUpdateGraceStore(file, buildEpoch).initialize(activation, origin, apiOrigin);
    const restarted = createUpdateGraceStore(file, buildEpoch);
    await restarted.initialize(legacy, origin, apiOrigin);
    assert.equal(restarted.allows(legacy, origin, apiOrigin), false, "the original denial is not recalculated");
  });
}

test("pre-build activation qualifies when the separate Den API is mounted at /api/den", async t => {
  const file = await setup(t);
  const store = createUpdateGraceStore(file, buildEpoch);
  const web = sandboxFeatureDenOrigin(origin);
  const api = sandboxFeatureDenOrigin(`${apiOrigin}/api/den`);
  assert.equal(web, origin);
  assert.equal(api, apiOrigin);
  await store.initialize(legacy, web, api);
  assert.equal(store.allows(legacy, web, api), true);
  assert.equal(store.allows(legacy, api, api), false);
  assert.equal(store.allows(legacy, web, web), false);
});

test("an unreadable or invalid decision does not grant grace", async t => {
  const file = await setup(t);
  await writeFile(file, "{");
  const store = createUpdateGraceStore(file, buildEpoch);
  await store.initialize(legacy, origin, apiOrigin);
  assert.equal(store.allows(legacy, origin, apiOrigin), false);
});

for (const stamp of [undefined, "invalid"]) {
  test(`missing or invalid build timestamp (${stamp}) fails closed and logs a warning`, async t => {
    const file = await setup(t);
    const warnings = [];
    const store = createUpdateGraceStore(file, stamp, message => warnings.push(message));
    await store.initialize(legacy, origin, apiOrigin);
    assert.equal(store.allows(legacy, origin, apiOrigin), false);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /build time is missing or invalid/);
    const later = createUpdateGraceStore(file, buildEpoch);
    await later.initialize(legacy, origin, apiOrigin);
    assert.equal(later.allows(legacy, origin, apiOrigin), false);
  });
}

for (const answer of ["managed", "in_app"]) {
  test(`grace ends permanently when Den answers ${answer}`, async t => {
    const file = await setup(t);
    const store = createUpdateGraceStore(file, buildEpoch);
    await store.initialize(legacy, origin, apiOrigin);
    const restarted = createUpdateGraceStore(file, buildEpoch);
    await restarted.initialize(legacy, origin, apiOrigin);
    assert.equal(restarted.allows(legacy, origin, apiOrigin), true);
    assert.equal(restarted.allows(fresh, origin, apiOrigin), false);
    assert.equal(restarted.allows(legacy, "https://other.example.test", apiOrigin), false);
    assert.equal(restarted.allows(legacy, origin, "https://other.example.test"), false);
    let mode = null;
    let device = null;
    const read = createUpdatePolicyReader({ distribution: "enterprise", readDevice: () => device,
      readDen: () => mode, allowsGrace: () => restarted.allows(legacy, origin, apiOrigin) });
    assert.deepEqual(await read(), { managed: false, pending: false, policySource: null });
    device = { managed: true, mode: "managed", source: "fixture" };
    assert.equal((await read()).managed, true);
    device = { managed: false, mode: "in_app", source: "fixture" };
    assert.equal((await read()).policySource, "device");
    device = null;
    await restarted.consume();
    mode = answer;
    assert.deepEqual(await read(), { managed: answer === "managed", pending: false, policySource: "den" });
    mode = null;
    assert.equal((await read()).pending, true);
    const afterReset = createUpdateGraceStore(file, buildEpoch);
    await afterReset.initialize(legacy, origin, apiOrigin);
    assert.equal(afterReset.allows(legacy, origin, apiOrigin), false, "a reinstall or data clear that preserves the receipt cannot reopen grace");
    for (const distribution of ["public", "cloud"]) {
      const publicRead = createUpdatePolicyReader({ distribution, readDevice: () => null, readDen: () => null });
      assert.equal((await publicRead()).pending, false);
    }
  });
}
