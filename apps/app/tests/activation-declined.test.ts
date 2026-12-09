import { describe, expect, test } from "bun:test";

import { isActivationDeclinedError } from "../src/app/lib/den-handoff";

describe("isActivationDeclinedError", () => {
  test("recognizes the marker Electron leaves in a rejected invoke message", () => {
    const error = new Error(
      "Error invoking remote method 'openwork:desktop:invoke': Error: activation_declined: Activation was cancelled.",
    );
    expect(isActivationDeclinedError(error)).toBe(true);
  });

  test("recognizes an error carrying the code", () => {
    expect(isActivationDeclinedError(Object.assign(new Error("x"), { code: "activation_declined" }))).toBe(true);
  });

  test("ignores other errors", () => {
    expect(isActivationDeclinedError(new Error("network down"))).toBe(false);
    expect(isActivationDeclinedError(null)).toBe(false);
  });
});
