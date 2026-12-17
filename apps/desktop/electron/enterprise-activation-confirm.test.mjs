import assert from "node:assert/strict";
import { test } from "node:test";
import { buildEnterpriseActivationConfirmationView as buildView, createEnterpriseActivationConfirm } from "./enterprise-activation-confirm.mjs";

const origin = "https://portal.example.test";
const apiOrigin = "https://api-portal.example.test";
const other = "https://api.other-vendor.org";
const webRow = { label: "Web server", value: origin };
const apiRow = { label: "API server", value: apiOrigin };
const splitConsent = "Sign-in and workspace connections use these servers. Continue only if your IT team manages them.";
const sameConsent = "Sign-in and workspace connections use this server. Continue only if your IT team manages it.";

test("initial split lists both endpoints without a same-site warning", () => {
  assert.deepEqual(buildView({ origin, apiOrigin }), {
    heading: "Link OpenWork Enterprise", rows: [webRow, apiRow],
    crossDomainWarning: null, consentLine: splitConsent, confirmLabel: "Link", cancelLabel: "Cancel",
  });
});

test("server switch shows switch copy and the muted current address before the new pair", () => {
  const view = buildView({ origin, apiOrigin, previousOrigin: other, reason: "server_switch" });
  assert.equal(view.heading, "Switch Enterprise server");
  assert.deepEqual(view.rows, [{ label: "Current", value: other, muted: true }, webRow, apiRow]);
  assert.equal(view.confirmLabel, "Switch server");
  assert.equal(view.consentLine, "Sign-in and workspace connections will move to these servers. Continue only if your IT team manages them.");
  const single = buildView({ origin, previousOrigin: other, reason: "server_switch" });
  assert.equal(single.heading, "Switch Enterprise server");
  assert.equal(single.confirmLabel, "Switch server");
  assert.equal(single.consentLine, "Sign-in and workspace connections will move to this server. Continue only if your IT team manages it.");
});

test("split backfill confirms trust for the new API", () => {
  const view = buildView({ origin, apiOrigin, previousOrigin: origin, reason: "api_backfill" });
  assert.equal(view.heading, "Trust Enterprise API server");
  assert.deepEqual(view.rows, [webRow, apiRow]);
  assert.equal(view.confirmLabel, "Trust server");
  assert.equal(view.consentLine, splitConsent);
});

for (const reason of ["initial", "api_backfill"]) {
  for (const apiOrigin of [null, origin]) {
    test(`${reason} with ${apiOrigin ?? "no API override"} shows one address`, () => {
      assert.deepEqual(buildView({ origin, apiOrigin, reason }), {
        heading: "Link OpenWork Enterprise", rows: [webRow], crossDomainWarning: null,
        consentLine: sameConsent, confirmLabel: "Link", cancelLabel: "Cancel",
      });
    });
  }
}

test("API switch identifies the old and new API and the sign-in consequence", () => {
  assert.deepEqual(buildView({ origin, apiOrigin: other, previousApiOrigin: apiOrigin, reason: "api_change" }), {
    heading: "Switch Enterprise API server",
    rows: [webRow, { label: "Previous API", value: apiOrigin, muted: true }, { label: "New API", value: other }],
    crossDomainWarning: "API server is on a different domain than the Web server.",
    consentLine: `${splitConsent} You may need to sign in again.`, confirmLabel: "Switch server", cancelLabel: "Cancel",
  });
});

test("API switch back to the Web address still shows both old and new API values", () => {
  const view = buildView({ origin, previousOrigin: other, reason: "api_change" });
  assert.deepEqual(view.rows, [webRow, { label: "Previous API", value: other, muted: true }, { label: "New API", value: origin }]);
  assert.equal(view.crossDomainWarning, null);
});

test("initial cross-domain pairing gets an explicit warning", () => {
  assert.equal(buildView({ origin, apiOrigin: other }).crossDomainWarning, "API server is on a different domain than the Web server.");
});

function fakeWindow({ minimized = false, destroyed = false } = {}) {
  const calls = [];
  return { calls, isDestroyed: () => destroyed, isMinimized: () => minimized,
    restore: () => calls.push("restore"), show: () => calls.push("show"), focus: () => calls.push("focus") };
}

function setup({ window = fakeWindow(), env = {}, status = "approved", throws = false } = {}) {
  let view;
  const confirm = createEnterpriseActivationConfirm({ getWindow: () => window, env,
    showConfirmationDialog: async (parent, input) => {
      assert.equal(parent, window);
      view = input;
      if (throws) throw new Error("Sheet unavailable");
      return { status };
    } });
  return { confirm, view: () => view };
}

for (const status of ["approved", "declined", "unavailable"]) {
  test(`forwards the sheet's ${status} outcome`, async () => {
    const s = setup({ status });
    const activation = { origin, apiOrigin };
    assert.deepEqual(await s.confirm(activation), { status });
    assert.deepEqual(s.view(), buildView(activation));
  });
}

test("auto-confirm does not need a window or sheet", async () => {
  const s = setup({ window: null, env: { OPENWORK_ENTERPRISE_ACTIVATION_AUTO_CONFIRM: "1" } });
  assert.deepEqual(await s.confirm({ origin }), { status: "approved" });
  assert.equal(s.view(), undefined);
});

for (const [label, options] of [["missing parent", { window: null }], ["destroyed parent", { window: fakeWindow({ destroyed: true }) }], ["sheet error", { throws: true }]]) {
  test(`${label} makes confirmation unavailable`, async () => {
    assert.deepEqual(await setup(options).confirm({ origin }), { status: "unavailable" });
  });
}

test("minimized parent is restored and focused before confirmation", async () => {
  const window = fakeWindow({ minimized: true });
  assert.deepEqual(await setup({ window }).confirm({ origin }), { status: "approved" });
  assert.deepEqual(window.calls, ["restore", "show", "focus"]);
});
