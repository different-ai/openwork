import assert from "node:assert/strict";
import { test } from "node:test";
import { confirmTranscription } from "./transcription-consent.mjs";

const clip = {
  durationMs: 1250, language: "en", priceMicroUsd: 20000, organizationId: "org_example",
  modelId: "short-audio", upstreamOrigin: "https://speech.example", gatewayOrigin: "https://gateway.example",
};

test("discard is the default; only a decision in the original window can release a clip", async () => {
  const window = { isFocused: () => true, isDestroyed: () => false };
  let current = window;
  let response = 0;
  let last;
  const abort = new AbortController();
  const confirm = confirmTranscription(() => current, { showMessageBox: async (parent, options) => {
    assert.equal(parent, window);
    last = options;
    return { response };
  } });
  assert.equal(await confirm(clip, abort.signal), false);
  assert.equal(last.defaultId, 0);
  assert.equal(last.cancelId, 0);
  assert.deepEqual(last.buttons, ["Discard", "Send audio"]);
  assert.equal(last.signal, abort.signal);
  assert.match(last.message, /1.3 seconds.*speech\.example.*\$0\.02 USD/);
  assert.match(last.detail, /short-audio via https:\/\/gateway\.example/);
  response = 1;
  assert.equal(await confirm({ ...clip, priceMicroUsd: 1 }, abort.signal), true);
  assert.match(last.message, /\$0\.000001 USD/);
  const switched = confirm(clip, abort.signal);
  current = { ...window };
  assert.equal(await switched, false);
  current = window;
  const cancelled = confirm(clip, abort.signal);
  abort.abort();
  assert.equal(await cancelled, false);
});

test("missing, background or closed windows cannot ask", async () => {
  const dialog = { showMessageBox: () => assert.fail("unexpected prompt") };
  for (const win of [null, { isDestroyed: () => true }, { isDestroyed: () => false, isFocused: () => false }]) {
    assert.equal(await confirmTranscription(() => win, dialog)(clip, new AbortController().signal), false);
  }
});
