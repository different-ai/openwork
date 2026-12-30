/** @jsxImportSource react */
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { OpenworkSandboxSupportResponse } from "@/app/lib/openwork-server";
import { SandboxSupportNotice } from "@/react-app/domains/settings/panels/sandbox-support-notice";

const setup: OpenworkSandboxSupportResponse = { state: "turn_on", message: "Windows needs one change before the sandbox can run.", action: "An administrator has to approve it.", canTurnOn: true };

function render(support: OpenworkSandboxSupportResponse, options: { cloud?: boolean; starting?: boolean; failed?: boolean } = {}) {
  return renderToStaticMarkup(<SandboxSupportNotice support={support} cloud={options.cloud ?? false} starting={options.starting ?? false} failed={options.failed ?? false} onTurnOn={() => undefined} />);
}

test("setup explains the change and offers one button on this computer only", () => {
  const html = render(setup);
  expect(html).toContain('role="status"');
  expect(html).toContain(setup.message);
  expect(html).toContain("Turn on</button>");
  expect(render(setup, { starting: true })).toContain("disabled");
  expect(render(setup, { failed: true })).toContain("Couldn&#x27;t start sandbox setup.");
  expect(render({ ...setup, canTurnOn: false })).not.toContain("<button");
});

test("a computer that can't run the sandbox points to Cloud only when the member has it", () => {
  const support: OpenworkSandboxSupportResponse = { state: "unavailable", message: "This Mac can't run the sandbox.", action: "It needs a Mac with Apple silicon.", canTurnOn: false };
  expect(render(support)).not.toContain("Run in Cloud");
  expect(render(support, { cloud: true })).toContain("choose Run in Cloud");
});
