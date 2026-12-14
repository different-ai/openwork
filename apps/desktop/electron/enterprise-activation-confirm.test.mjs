import assert from "node:assert/strict";
import { test } from "node:test";
import { createEnterpriseActivationConfirm } from "./enterprise-activation-confirm.mjs";

const origin = "https://portal.example.com";
const apiOrigin = "https://api-portal.example.com";
const previousOrigin = "https://previous.example.net";
const previousApiOrigin = "https://old-api.example.com";
function fakeWindow({ minimized = false, destroyed = false } = {}) {
  const calls = [];
  return { calls, isDestroyed: () => destroyed, isMinimized: () => minimized,
    restore: () => calls.push("restore"), show: () => calls.push("show"), focus: () => calls.push("focus") };
}
function setup({ window = fakeWindow(), env = {}, response = 0, throws = false } = {}) {
  let options;
  const confirm = createEnterpriseActivationConfirm({ getWindow: () => window, env,
    showMessageBox: async (parent, input) => {
      assert.equal(parent, window);
      options = input;
      if (throws) throw new Error("Modal unavailable");
      return { response };
    } });
  return { confirm, options: () => options };
}

for (const reason of ["initial", "server_switch", "api_backfill", "api_change"]) {
  test(`${reason} uses outcome-specific copy with both servers and default Cancel`, async () => {
    const s = setup();
    assert.deepEqual(await s.confirm({ origin, apiOrigin, previousOrigin: reason === "initial" ? null : previousOrigin,
      previousApiOrigin, reason }), { status: "approved" });
    const options = s.options();
    const safety = "Continue only if your IT team manages these servers.";
    const expected = reason === "api_backfill" ? {
      title: "Trust Enterprise API server", message: `Trust ${apiOrigin} for ${origin}?`, buttons: ["Trust server", "Cancel"],
      detail: `${origin} routes sign-in and workspace connections through ${apiOrigin}. ${safety}`,
    } : reason === "api_change" ? {
      title: "Confirm new Enterprise API server", message: `Switch ${origin} to ${apiOrigin}?`, buttons: ["Switch server", "Cancel"],
      detail: `Sign-in and workspace connections will use ${apiOrigin} instead of ${previousApiOrigin}. You may need to sign in again. ${safety}`,
    } : {
      title: "Link OpenWork Enterprise", message: `Link OpenWork Enterprise to ${origin}?`, buttons: ["Link", "Cancel"],
      detail: `${reason === "server_switch" ? `OpenWork Enterprise is currently linked to ${previousOrigin}.\n\n` : ""}Sign-in and workspace connections will also use ${apiOrigin}. ${safety}`,
    };
    assert.deepEqual(options, { type: "question", ...expected, defaultId: 1, cancelId: 1, noLink: true });
  });
}
for (const [web, api, warning] of [
  [origin, apiOrigin, false], [origin, "https://api.example.org", true],
  ["https://portal.example.co.uk", "https://api.example.co.uk", false],
  ["https://portal.example.co.uk", "https://api.other.co.uk", true],
  ["https://tenant-a.github.io", "https://tenant-b.github.io", true],
]) {
  test(`registrable-site warning for ${web} and ${api}: ${warning}`, async () => {
    const s = setup();
    await s.confirm({ origin: web, apiOrigin: api });
    assert.equal(s.options().detail.includes(`${api} is on a different domain than ${web}.`), warning);
  });
}

test("same-origin initial and API change copy names the server", async () => {
  const s = setup();
  await s.confirm({ origin });
  assert.equal(s.options().detail, "Continue only if your IT team manages this server.");
  await s.confirm({ origin, previousApiOrigin, reason: "api_change" });
  assert.equal(s.options().message, `Switch ${origin} to ${origin}?`);
  assert.ok(s.options().detail.includes(previousApiOrigin));
});
for (const backfillApi of [null, origin]) {
  test(`legacy same-origin backfill uses the one-address Link copy (${backfillApi})`, async () => {
    const s = setup();
    await s.confirm({ origin, apiOrigin: backfillApi, previousOrigin: origin, reason: "api_backfill" });
    const { title, message, detail, buttons } = s.options();
    assert.deepEqual({ title, message, detail, buttons }, {
      title: "Link OpenWork Enterprise", message: `Link OpenWork Enterprise to ${origin}?`,
      detail: "Continue only if your IT team gave you this address.", buttons: ["Link", "Cancel"],
    });
  });
}
for (const response of [1, 2, -1]) {
  test(`response ${response} is an explicit decline`, async () => {
    assert.deepEqual(await setup({ response }).confirm({ origin }), { status: "declined" });
  });
}
test("auto-confirm returns approved without a window or modal", async () => {
  const s = setup({ window: null, env: { OPENWORK_ENTERPRISE_ACTIVATION_AUTO_CONFIRM: "1" } });
  assert.deepEqual(await s.confirm({ origin }), { status: "approved" });
  assert.equal(s.options(), undefined);
});
for (const options of [{ window: null }, { window: fakeWindow({ destroyed: true }) }, { throws: true }]) {
  test("missing/destroyed window and modal failure are unavailable, never declined", async () => {
    assert.deepEqual(await setup(options).confirm({ origin }), { status: "unavailable" });
  });
}
test("minimized window is restored and focused before confirmation", async () => {
  const window = fakeWindow({ minimized: true });
  assert.deepEqual(await setup({ window }).confirm({ origin }), { status: "approved" });
  assert.deepEqual(window.calls, ["restore", "show", "focus"]);
});
