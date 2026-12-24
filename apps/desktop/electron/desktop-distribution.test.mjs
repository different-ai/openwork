import assert from "node:assert/strict";
import test from "node:test";
import {
  desktopActivationRequired,
  enterpriseActivationComplete,
  ENTERPRISE_DESKTOP_DISTRIBUTION,
} from "./desktop-distribution.mjs";

const activatedAt = "2026-01-01T00:00:00.000Z";

for (const denBaseUrl of ["  https://den.example  ", "http://den.example"]) {
  test(`enterprise activation is complete for ${JSON.stringify(denBaseUrl)}`, () => {
    assert.equal(enterpriseActivationComplete({ enterpriseActivation: { activatedAt, denBaseUrl } }), true);
  });
}

for (const denBaseUrl of ["not a url", "javascript:alert(1)", "ftp://x"]) {
  test(`enterprise activation is incomplete for ${JSON.stringify(denBaseUrl)}`, () => {
    assert.equal(enterpriseActivationComplete({ enterpriseActivation: { activatedAt, denBaseUrl } }), false);
  });
}

test("enterprise activation is incomplete without activatedAt", () => {
  assert.equal(enterpriseActivationComplete({
    enterpriseActivation: { denBaseUrl: "https://den.example" },
  }), false);
});

test("enterprise distribution still requires activation when the stored activation is invalid", () => {
  assert.equal(desktopActivationRequired(ENTERPRISE_DESKTOP_DISTRIBUTION, {
    enterpriseActivation: { activatedAt, denBaseUrl: "not a url" },
  }), true);
});
