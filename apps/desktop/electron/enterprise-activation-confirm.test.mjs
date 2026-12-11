import assert from "node:assert/strict";
import { test } from "node:test";

import { createEnterpriseActivationConfirm } from "./enterprise-activation-confirm.mjs";

const origin = "https://den.example.com";
const previousOrigin = "https://previous.example.com";

function fakeWindow({ minimized = false } = {}) {
  const calls = [];
  return {
    calls,
    isMinimized: () => minimized,
    restore: () => calls.push("restore"),
    show: () => calls.push("show"),
    focus: () => calls.push("focus"),
  };
}

test("native activation confirmation names the destination and defaults to Cancel", async () => {
  const window = fakeWindow();
  const confirm = createEnterpriseActivationConfirm({
    getWindow: () => window,
    env: {},
    showMessageBox: async (parent, options) => {
      assert.equal(parent, window);
      assert.ok(options.message.includes(origin));
      assert.match(options.detail, /only if your IT team gave you this address/i);
      assert.deepEqual(options.buttons, ["Link", "Cancel"]);
      assert.equal(options.defaultId, 1);
      assert.equal(options.cancelId, 1);
      return { response: 0 };
    },
  });
  assert.equal(await confirm({ origin, previousOrigin: null }), true);
});

test("a switch names the previous origin and declining returns false", async () => {
  const confirm = createEnterpriseActivationConfirm({
    getWindow: () => fakeWindow(),
    env: { OPENWORK_ENTERPRISE_ACTIVATION_AUTO_CONFIRM: "true" },
    showMessageBox: async (_window, options) => {
      assert.ok(options.message.includes(origin));
      assert.ok(options.detail.includes(previousOrigin));
      return { response: 1 };
    },
  });
  assert.equal(await confirm({ origin, previousOrigin }), false);
});

test("the environment opt-in bypasses the dialog", async () => {
  const confirm = createEnterpriseActivationConfirm({
    getWindow: () => assert.fail("should not need a window"),
    env: { OPENWORK_ENTERPRISE_ACTIVATION_AUTO_CONFIRM: "1" },
    showMessageBox: () => assert.fail("should not open a dialog"),
  });
  assert.equal(await confirm({ origin }), true);
});

test("confirmation fails closed when the main window is unavailable", async () => {
  const confirm = createEnterpriseActivationConfirm({
    getWindow: () => null,
    env: {},
    showMessageBox: () => assert.fail("should not open an unparented dialog"),
  });
  assert.equal(await confirm({ origin }), false);
});

test("a minimized window is restored and brought forward before the dialog", async () => {
  const window = fakeWindow({ minimized: true });
  let callsAtDialog = [];
  const confirm = createEnterpriseActivationConfirm({
    getWindow: () => window,
    env: {},
    showMessageBox: async () => {
      callsAtDialog = [...window.calls];
      return { response: 0 };
    },
  });
  assert.equal(await confirm({ origin }), true);
  assert.deepEqual(callsAtDialog, ["restore", "show", "focus"]);
});

test("a sibling API requires interactive confirmation that names both hosts", async () => {
  const webOrigin = "https://console.example.test";
  const apiOrigin = "https://api-console.example.test";
  const confirm = createEnterpriseActivationConfirm({
    getWindow: () => fakeWindow(),
    env: { OPENWORK_ENTERPRISE_ACTIVATION_AUTO_CONFIRM: "1" },
    showMessageBox: async (_window, options) => {
      assert.ok(options.message.includes(webOrigin));
      assert.ok(options.detail.includes(apiOrigin));
      assert.match(options.detail, /your IT team gave you both addresses/i);
      assert.equal(options.defaultId, 1);
      return { response: 1 };
    },
  });
  assert.equal(await confirm({ origin: webOrigin, apiOrigin, requireInteractive: true }), false);
});
