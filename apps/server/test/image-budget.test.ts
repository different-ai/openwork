import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createImageBudget, openImageBudget } from "../src/extensions/image-budget.js";

async function file(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "image-budget-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return join(root, "images.db");
}

const signal = new AbortController().signal;
const request = (requestId: string, workspaceId = "one") => ({
  requestId, workspaceId, provider: "local", model: "sample", priceMicroUsd: 20_000,
});

test("two connections share one ceiling; uncertain usage and abandoned holds survive restart", async t => {
  const path = await file(t);
  await createImageBudget(path, { one: 40_000, two: 20_000 });
  const a = await openImageBudget(path);
  const b = await openImageBudget(path);
  const [first, second, third] = await Promise.all([
    a.meter.reserve(request("first"), signal), b.meter.reserve(request("second"), signal), a.meter.reserve(request("third"), signal),
  ]);
  assert.ok(first && second);
  assert.equal(third, null);
  await first.finish("unknown");
  assert.equal(await a.meter.reserve(request("fourth"), signal), null);
  const other = await b.meter.reserve(request("other", "two"), signal);
  assert.ok(other);
  await other.finish("generated");
  await other.finish("generated");
  await assert.rejects(other.finish("not_dispatched"), /Conflicting/);
  a.close();
  b.close();
  const restarted = await openImageBudget(path);
  t.after(restarted.close);
  assert.deepEqual(restarted.balance("one"), {
    limitMicroUsd: 40_000, heldMicroUsd: 40_000, chargedMicroUsd: 0, availableMicroUsd: 0,
  });
  assert.deepEqual(restarted.pending("one").map(({ requestId, state }) => [requestId, state]).sort(),
    [["first", "unknown"], ["second", "reserved"]]);
  assert.equal(await restarted.meter.reserve(request("fifth"), signal), null);
  restarted.reconcileOffline("first", "generated");
  restarted.reconcileOffline("first", "generated");
  assert.throws(() => restarted.reconcileOffline("first", "not_dispatched"), /Conflicting/);
  restarted.reconcileOffline("second", "not_dispatched");
  assert.deepEqual(restarted.pending("one"), []);
  assert.equal(restarted.balance("two")?.chargedMicroUsd, 20_000);
  assert.equal(restarted.balance("one")?.availableMicroUsd, 20_000);
  await assert.rejects(restarted.meter.reserve(request("second"), signal));
  const final = await restarted.meter.reserve(request("final"), signal);
  assert.ok(final);
  await final.finish("not_dispatched");
  assert.equal(restarted.balance("one")?.availableMicroUsd, 20_000);
});

test("opening a missing ledger, overwriting caps and charging an unknown workspace fail closed", async t => {
  const path = await file(t);
  await assert.rejects(openImageBudget(path));
  for (const cap of [0.5, Number.MAX_SAFE_INTEGER + 1, -1, NaN]) {
    await assert.rejects(createImageBudget(path, { one: cap }));
  }
  await createImageBudget(path, { one: 20_000, zero: 0 });
  await assert.rejects(createImageBudget(path, { one: 200_000 }));
  await symlink(path, `${path}.link`);
  await assert.rejects(openImageBudget(`${path}.link`));
  const ledger = await openImageBudget(path);
  t.after(ledger.close);
  assert.equal(await ledger.meter.reserve(request("missing", "other"), signal), null);
  assert.equal(await ledger.meter.reserve(request("zero", "zero"), signal), null);
  await assert.rejects(ledger.meter.reserve(request("aborted"), AbortSignal.abort()));
  await assert.rejects(ledger.meter.reserve({ ...request("negative"), priceMicroUsd: -1 }, signal));
  assert.equal(ledger.balance("one")?.availableMicroUsd, 20_000);
  assert.equal(ledger.balance("other"), null);
  assert.equal((await readFile(path)).includes("aborted"), false);
});
