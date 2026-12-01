import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import {
  handleSelectClientCertificate,
  installClientCertificateHandler,
} from "./client-certificates.mjs";

describe("select-client-certificate handler", () => {
  it("declines client certificates for null webContents background requests", () => {
    for (const webContents of [null, undefined]) {
      let prevented = 0;
      const replies = [];
      handleSelectClientCertificate(
        { preventDefault: () => { prevented += 1; } },
        webContents,
        "https://api.example.com:443",
        [{ subjectName: "test-cert" }],
        (...args) => replies.push(args),
      );
      assert.equal(prevented, 1);
      assert.deepEqual(replies, [[]]);
    }
  });

  it("does not interfere when webContents is present", () => {
    let prevented = 0;
    const replies = [];
    handleSelectClientCertificate(
      { preventDefault: () => { prevented += 1; } },
      { id: 42 },
      "https://mtls.example.com:443",
      [{ subjectName: "test-cert" }],
      (...args) => replies.push(args),
    );
    assert.equal(prevented, 0);
    assert.deepEqual(replies, []);
  });

  it("registers on app select-client-certificate and enforces the null-webContents guard", () => {
    const fakeApp = new EventEmitter();
    installClientCertificateHandler(fakeApp);

    let bgPrevented = 0;
    const bgReplies = [];
    fakeApp.emit(
      "select-client-certificate",
      { preventDefault: () => { bgPrevented += 1; } },
      null,
      "https://api.example.com:443",
      [{ subjectName: "bg-cert" }],
      (...args) => bgReplies.push(args),
    );
    assert.equal(bgPrevented, 1);
    assert.deepEqual(bgReplies, [[]]);

    let wcPrevented = 0;
    const wcReplies = [];
    fakeApp.emit(
      "select-client-certificate",
      { preventDefault: () => { wcPrevented += 1; } },
      { id: 7 },
      "https://mtls.example.com:443",
      [{ subjectName: "wc-cert" }],
      (...args) => wcReplies.push(args),
    );
    assert.equal(wcPrevented, 0);
    assert.deepEqual(wcReplies, []);
  });
});
