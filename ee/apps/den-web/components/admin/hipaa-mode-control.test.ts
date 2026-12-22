import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HipaaModeControl } from "./hipaa-mode-control";

function render(hipaaMode: boolean, restrictedDeployment: boolean, hipaaEligible = true) {
  return renderToStaticMarkup(createElement(HipaaModeControl, {
    organizationId: "org_unit", policy: { hipaaEligible, hipaaMode, restrictedDeployment }, reload: () => {},
  }));
}

test("non-Enterprise organizations have no control, including after a downgrade", () => {
  assert.equal(render(false, true, false), "");
  const downgraded = render(true, true, false);
  assert.match(downgraded, /restrictions remain on/);
  assert.doesNotMatch(downgraded, /<button/);
});

test("shared deployment cannot change policy even when the organization is already restricted", () => {
  for (const current of [false, true]) {
    const html = render(current, false);
    assert.match(html, /<button[^>]*disabled/);
    assert.match(html, /dedicated deployment/);
  }
});

test("the dedicated control presents the stored decision and never implies certification", () => {
  assert.match(render(false, true), /Enable HIPAA mode/);
  assert.match(render(true, true), /Disable HIPAA mode/);
  assert.match(render(true, true), /does not sign a BAA/);
  assert.doesNotMatch(render(false, true), /<button[^>]*disabled/);
});
