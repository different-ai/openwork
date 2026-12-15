import assert from "node:assert/strict";
import { test } from "node:test";
import { createUpdatePolicyReader } from "./update-policy.mjs";

const devicePolicies = {
  managed: { mode: "managed", managed: true, source: "device" },
  in_app: { mode: "in_app", managed: false, source: "device" },
  absent: null,
};

for (const [deviceMode, device] of Object.entries(devicePolicies)) {
  for (const distribution of ["enterprise", "public", "cloud"]) {
    for (const connection of ["online", "offline", "signed out"]) {
      for (const mode of ["managed", "in_app", null]) {
        test(`${distribution}, ${connection}, device=${deviceMode}, ${connection === "online" ? "Den" : "cached"}=${mode}`, async () => {
          let reads = 0;
          const read = createUpdatePolicyReader({ distribution, readDevice: () => device, readDen: () => { reads++; return mode; } });
          assert.deepEqual(await read(), {
            managed: device ? device.managed : mode === "managed",
            pending: !device && mode === null && distribution === "enterprise",
            policySource: device ? "device" : mode ? "den" : null,
          });
          assert.equal(reads, device ? 0 : 1);
        });
      }
    }
  }
}

test("a device read error never consults a permissive Den answer or grace", async () => {
  for (const policyReadError of /** @type {const} */ (["timeout", "unreadable"])) {
    const read = createUpdatePolicyReader({
      distribution: "enterprise",
      readDevice: () => ({ managed: true, policyReadError }),
      readDen: () => assert.fail("Den must not be consulted"),
      allowsGrace: () => assert.fail("Grace must not be consulted"),
    });
    assert.deepEqual(await read(true), { managed: false, pending: false, policySource: null, policyReadError });
  }
});

test("losing the local policy source remains fail-open on public and fail-closed on enterprise", async () => {
  for (const distribution of ["public", "enterprise"]) {
    const read = createUpdatePolicyReader({ distribution, readDevice: () => null, readDen: () => { throw new Error("unavailable"); } });
    assert.equal((await read()).pending, distribution === "enterprise");
  }
});
