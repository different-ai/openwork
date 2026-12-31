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

test("a device read that never answered keeps the last answer for a bounded number of reads", async () => {
  const unanswered = { managed: true, mode: "managed", source: "device", unanswered: true };
  for (const [answer, managed] of [[{ mode: "self", managed: false, source: null }, false], [devicePolicies.managed, true]]) {
    let device = unanswered;
    const read = createUpdatePolicyReader({ distribution: "public", readDevice: () => device, readDen: () => null });
    assert.equal((await read()).managed, true, "blocks until the device has answered once");
    device = answer;
    assert.equal((await read()).managed, managed);
    device = unanswered;
    for (let index = 0; index < 10; index += 1) assert.equal((await read()).managed, managed);
    assert.equal((await read()).managed, true, "blocks again when the device stays silent");
    device = answer;
    assert.equal((await read()).managed, managed);
  }
});

test("an unreadable device policy blocks even after an unmanaged answer", async () => {
  let readDevice = () => ({ mode: "self", managed: false, source: null });
  const read = createUpdatePolicyReader({ distribution: "public", readDevice: () => readDevice(), readDen: () => null });
  assert.equal((await read()).managed, false);
  readDevice = () => ({ mode: "managed", managed: true, source: "device" });
  assert.equal((await read()).managed, true);
  readDevice = () => { throw new Error("unreadable"); };
  assert.equal((await read()).managed, true);
});

test("losing the local policy source remains fail-open on public and fail-closed on enterprise", async () => {
  for (const distribution of ["public", "enterprise"]) {
    const read = createUpdatePolicyReader({ distribution, readDevice: () => null, readDen: () => { throw new Error("unavailable"); } });
    assert.equal((await read()).pending, distribution === "enterprise");
  }
});
