import assert from "node:assert/strict";
import { test } from "node:test";
import { MICROSOFT_365_FEATURES } from "@openwork/types/den/microsoft-365";
import { visibleNativePermissionGroups } from "./google-workspace-permissions";
import { MICROSOFT_365_DEFAULT_FEATURES, MICROSOFT_365_DISPLAY_SCOPES, MICROSOFT_365_PERMISSION_GROUPS } from "./microsoft-365-permissions";

const keys = (groups: readonly { permissions: readonly { key: string }[] }[]) => groups.flatMap((group) => group.permissions.map((permission) => permission.key));

test("every Microsoft 365 permission is offered once and the transcript permission is opt-in", () => {
  assert.deepEqual([...keys(MICROSOFT_365_PERMISSION_GROUPS)].sort(), [...MICROSOFT_365_FEATURES].sort());
  assert.equal(MICROSOFT_365_DEFAULT_FEATURES.some((feature) => feature === "teamsTranscriptRead"), false);
  const teams = MICROSOFT_365_PERMISSION_GROUPS.find((group) => group.name === "Teams");
  const transcript = teams?.permissions.find((permission) => permission.key === "teamsTranscriptRead");
  assert.ok(transcript);
  assert.match(transcript?.detail ?? "", /admin consent/);
  for (const scope of ["OnlineMeetings.Read", "OnlineMeetingTranscript.Read.All"]) assert.equal(MICROSOFT_365_DISPLAY_SCOPES.has(scope), true, scope);
});

test("all Microsoft 365 permissions are visible without rollout flags", () => {
  const visible = keys(visibleNativePermissionGroups(MICROSOFT_365_PERMISSION_GROUPS, () => false, ["mailRead"]));
  assert.deepEqual(visible, keys(MICROSOFT_365_PERMISSION_GROUPS));
});

test("channel message permissions are opt-in and generally available", () => {
  for (const key of ["teamsChannelRead", "teamsChannelSend"] as const) {
    assert.equal(MICROSOFT_365_DEFAULT_FEATURES.includes(key), false);
    const perm = MICROSOFT_365_PERMISSION_GROUPS.flatMap((group) => group.permissions).find((entry) => entry.key === key);
    assert.ok(perm);
  }
  for (const scope of ["ChannelMessage.Read.All", "ChannelMessage.Send"]) {
    assert.equal(MICROSOFT_365_DISPLAY_SCOPES.has(scope), true, scope);
  }
});
