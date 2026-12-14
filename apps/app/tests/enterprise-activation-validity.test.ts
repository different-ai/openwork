import { describe, expect, test } from "bun:test";
import type { DenBootstrapConfig } from "../src/app/lib/den";
import type { DesktopDistributionInfo } from "../src/app/lib/desktop";
import { enterpriseActivationRequired } from "../src/app/lib/enterprise-activation";

const validActivation = {
  activatedAt: "2026-12-08T00:00:00.000Z",
  denBaseUrl: "https://openwork.example.com",
};

const cases: Array<[string, unknown, boolean]> = [
  ["HTTPS URL", validActivation, false],
  ["HTTP URL", { ...validActivation, denBaseUrl: "http://openwork.example.com" }, false],
  ["missing activation", undefined, true],
  ["null activation", null, true],
  ["missing activatedAt", { denBaseUrl: validActivation.denBaseUrl }, true],
  ["empty activatedAt", { ...validActivation, activatedAt: "" }, true],
  ["blank activatedAt", { ...validActivation, activatedAt: "  " }, true],
  ["non-string activatedAt", { ...validActivation, activatedAt: 123 }, true],
  ["missing URL", { activatedAt: validActivation.activatedAt }, true],
  ["empty URL", { ...validActivation, denBaseUrl: "" }, true],
  ["invalid URL", { ...validActivation, denBaseUrl: "not a URL" }, true],
  ["non-HTTP URL", { ...validActivation, denBaseUrl: "ftp://openwork.example.com" }, true],
  ["non-string URL", { ...validActivation, denBaseUrl: new URL(validActivation.denBaseUrl) }, true],
];

for (const flavor of ["enterprise", "public"] as const) {
  const distribution: DesktopDistributionInfo = {
    flavor,
    requireActivation: flavor === "enterprise",
    requireSignin: true,
    appName: flavor === "enterprise" ? "OpenWork Enterprise" : "OpenWork",
    appIdentifier: "com.example.openwork",
    protocolScheme: "openwork",
  };

  describe(`${flavor} activation`, () => {
    test.each(cases)("checks %s when activation is required", (_label, activation, required) => {
      expect(enterpriseActivationRequired(distribution, {
        requireActivation: flavor === "public",
        enterpriseActivation: activation as DenBootstrapConfig["enterpriseActivation"],
      })).toBe(required);
    });

    test("does not require activation when it is disabled", () => {
      expect(enterpriseActivationRequired({ ...distribution, requireActivation: false }, {})).toBe(false);
    });
  });
}
