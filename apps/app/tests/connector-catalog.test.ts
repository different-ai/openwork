import { expect, test } from "bun:test";
import { discoveryPresets, groupConnectorPresets, connectorNeedsOrganizationApp, matchesConnector, needsAccessRequest } from "../src/react-app/domains/settings/connector-catalog";
import { parseDenLibraryOrgDirectory } from "../src/app/lib/den-library";
import type { DenExternalMcpPreset } from "../src/app/lib/den";

function preset(id: string, options: Partial<DenExternalMcpPreset> = {}): DenExternalMcpPreset {
  return { presetId: id, displayName: id, authType: "oauth", url: `https://${id}.test/mcp`, description: "", ...options };
}
const slack = preset("slack", { requiresOAuthClient: true });
const linear = preset("linear");

test("native suites are discoverable by service name, without duplicate setup after a grant", () => {
  const native = discoveryPresets([preset("google-workspace"), slack], new Map([["google-workspace", "https://google.example.test"]]));
  expect(native.map(p => p.presetId)).toEqual(["google-workspace", "microsoft-365", "slack"]);
  expect(native.filter(p => matchesConnector(p, " office 365 ")).map(p => p.displayName)).toEqual(["Microsoft 365"]);
  expect(native.filter(p => matchesConnector(p, "GMAIL")).map(p => p.displayName)).toEqual(["Google Workspace"]);
  const groups = groupConnectorPresets(native, new Set([native[0].url]), new Map([[native[0].url, {}]]));
  expect(groups.map(g => [g.kind, g.items.map(p => p.displayName)])).toEqual([
    ["signin", ["Google Workspace"]], ["setup", ["Microsoft 365", "slack"]],
  ]);
});

test("restricted members can discover every preset, sign in to granted tools and request the rest", () => {
  const access = { canSetUp: false, canAddPersonal: false };
  const key = preset("service", { authType: "apikey" });
  const catalog = discoveryPresets([slack, linear, key], new Map());
  const groups = groupConnectorPresets(catalog, new Set([slack.url]), new Map([[slack.url, {}]]), access);
  expect(groups.map(g => [g.kind, g.items.map(p => p.presetId)])).toEqual([
    ["signin", ["slack"]], ["setup", ["google-workspace", "microsoft-365"]], ["request", ["linear", "service"]],
  ]);
  const personal = { ...access, canAddPersonal: true };
  expect(needsAccessRequest(linear, personal)).toBe(false);
  expect(needsAccessRequest(key, personal)).toBe(true);
  expect(needsAccessRequest(slack, personal)).toBe(true);
  expect(needsAccessRequest(slack, { ...access, canSetUp: true })).toBe(false);
});

test("Library uses effective connector permissions when present", () => {
  const directory = (permissions: string[]) => parseDenLibraryOrgDirectory({ currentMember: { id: "member", permissions }, organization: { owner: { memberId: "owner", name: "Workspace owner" } } });
  expect(directory([]).canSetUpConnectors).toBe(false);
  expect(directory(["connections.view"]).canSetUpConnectors).toBe(false);
  expect(directory(["connections.view", "connections.manage"]).canSetUpConnectors).toBe(true);
  expect(directory([]).ownerName).toBe("Workspace owner");
});

test("a filtered Slack result keeps its own admin heading and action", () => {
  expect(groupConnectorPresets([slack], new Set())).toEqual([{ kind: "setup", items: [slack] }]);
  expect(connectorNeedsOrganizationApp(slack, true)).toBe(true);
});

test("the groups use the provider's requirements, not the app's name", () => {
  const presets = [slack, linear, preset("manual", {registrationStatus: "requires_client"}), preset("blocked", {registrationStatus:"dynamic_refused"}), preset("key", { authType:"apikey" }), preset("public",{authType:"none"})];
  expect(groupConnectorPresets(presets,new Set()).map(g=>[g.kind,g.items.map(p=>p.presetId)])).toEqual([
    ["signin",["linear"]], ["setup",["slack","manual","blocked"]], ["key",["key"]], ["instant",["public"]],
  ]);
  expect(connectorNeedsOrganizationApp(presets[2], false)).toBe(false);
});

test("a registered client, automatic registration or an existing connection takes precedence", () => {
  expect(connectorNeedsOrganizationApp({...slack,defaultOAuthClientId:"registered"},true)).toBe(false);
  for(const status of ["dynamic_open", "client_metadata"] as const) expect(connectorNeedsOrganizationApp({...linear,registrationStatus:status},true)).toBe(false);
  const added = new Set([slack.url]);
  expect(groupConnectorPresets([slack],added)[0].kind).toBe("added");
  expect(groupConnectorPresets([slack],added,new Map([[slack.url,{}]]))[0].kind).toBe("signin");
  expect(groupConnectorPresets([slack],added,new Map([[slack.url,{problem:{}}]]))[0].kind).toBe("setup");
  expect(groupConnectorPresets([slack],added,new Map([[slack.url,{needsAdmin:true}]]))[0].kind).toBe("setup");
});
