import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { decideToolCall, type DecideToolCallInput, type ToolEffect } from "@openwork/agent-rules/approvals/decide";
import { rulesFromPermissionConfig, winningRule } from "../src/effective-permissions.js";
import { createFileSendApprovals, type FileSendPolicy } from "../src/file-send-approval.js";
import permissionsPlugin from "../src/opencode-plugins/openwork-agent-permissions-v2.js";
import { sandboxHostRequest } from "../src/sandbox-host-guards.js";

const path = "/workspace/draft.txt";
type Assertion = { action: string; resource: string; save: readonly string[] };
type Row = { effect: ToolEffect; desktop: Assertion | "script-start" | "reply" | "slack-upload" };
const ACTIONS = {
  "read file": { effect: "read", desktop: { action: "read", resource: path, save: ["*"] } },
  "write outside plan folder": { effect: "write", desktop: { action: "edit", resource: path, save: ["*"] } },
  "ordinary shell": { effect: "write", desktop: { action: "shell", resource: "pwd", save: ["pwd *"] } },
  "read connected account": { effect: "read", desktop: { action: "fixture_mcp_list", resource: "fixture_mcp_list", save: ["*"] } },
  "change connected account": { effect: "external", desktop: { action: "fixture_mcp_update", resource: "fixture_mcp_update", save: ["*"] } },
  "create private artifact": { effect: "external", desktop: { action: "fixture_mcp_create_artifact", resource: "fixture_mcp_create_artifact", save: ["*"] } },
  "read skill": { effect: "read", desktop: { action: "skill", resource: "fixture-skill", save: ["fixture-skill"] } },
  "start tool script": { effect: "script", desktop: "script-start" },
  "delegate to sub-agent": { effect: "delegation", desktop: { action: "subagent", resource: "explore", save: ["explore"] } },
  "send file": { effect: "external", desktop: "slack-upload" },
  "answer question or submit form": { effect: "question", desktop: "reply" },
  "launch existing artifact": { effect: "read", desktop: { action: "fixture_mcp_launch_artifact", resource: "fixture_mcp_launch_artifact", save: ["*"] } },
} as const satisfies Record<string, Row>;

const MODES = {
  Plan: { agentMode: "plan", approvalMode: "auto" },
  "Build + Ask": { agentMode: "build", approvalMode: "ask" },
  "Build + Auto": { agentMode: "build", approvalMode: "auto" },
} as const satisfies Record<string, Pick<DecideToolCallInput, "agentMode" | "approvalMode">>;

type Action = keyof typeof ACTIONS;
type Mode = keyof typeof MODES;
type Outcome = "run" | "refuse" | "ask-once" | "ask-with-always";
type Difference = readonly [action: Action, mode: Mode, desktop: Outcome, shared: Outcome];
const KNOWN_DESKTOP_DIFFERENCES = [
  ["read file", "Build + Ask", "ask-with-always", "ask-once", "Desktop can save a native read approval."],
  ["write outside plan folder", "Build + Ask", "ask-with-always", "ask-once", "Desktop can save a native edit approval."],
  ["ordinary shell", "Plan", "run", "refuse", "Stock Plan only restricts edit, not native shell."],
  ["ordinary shell", "Build + Ask", "ask-with-always", "ask-once", "Desktop can save a command prefix."],
  ["read connected account", "Build + Ask", "ask-with-always", "ask-once", "The engine can save an MCP read approval."],
  ["change connected account", "Plan", "run", "refuse", "Desktop receives an MCP action without an effect-based Plan gate."],
  ["change connected account", "Build + Ask", "ask-with-always", "ask-once", "Engine MCP approval can be saved independently of Den policy."],
  ["change connected account", "Build + Auto", "run", "ask-once", "Desktop does not force a fresh chat approval on external effects."],
  ["create private artifact", "Plan", "run", "refuse", "Stock Plan edit restrictions do not cover creating an artifact."],
  ["create private artifact", "Build + Ask", "ask-with-always", "ask-once", "Engine MCP approval can be saved independently of artifact policy."],
  ["create private artifact", "Build + Auto", "run", "ask-once", "Desktop does not force a fresh chat approval for artifact creation."],
  ["read skill", "Build + Ask", "ask-with-always", "ask-once", "Desktop can save a native skill approval."],
  ["start tool script", "Plan", "run", "refuse", "Desktop checks nested tools, not entry into the script."],
  ["start tool script", "Build + Ask", "run", "ask-once", "Desktop checks nested tools but has no outer script approval."],
  ["delegate to sub-agent", "Build + Ask", "ask-with-always", "ask-once", "Desktop can save a native delegation approval."],
  ["send file", "Plan", "ask-once", "refuse", "Desktop File Send does not gate on Plan; the shared table refuses an external effect."],
  ["launch existing artifact", "Build + Ask", "ask-with-always", "ask-once", "Desktop can save an MCP launch approval without approving actions inside the artifact."],
] as const satisfies ReadonlyArray<readonly [...Difference, reason: string]>;

async function desktopOutcome(row: Row, mode: Mode): Promise<Outcome> {
  const assertion = row.desktop;
  if (assertion === "slack-upload") {
    const directory = fileURLToPath(new URL(".", import.meta.url));
    const policy: FileSendPolicy = {
      enabled: true, scope: { baseUrl: "https://fixture.invalid", organizationId: "fixture-org", memberId: "fixture-member" }, rules: [],
    };
    const service = createFileSendApprovals({ policy: async () => policy, storageDir: directory });
    const activePolicy = await service.policy();
    assert.ok(activePolicy);
    let outcome: Outcome = "run";
    await service.approve(activePolicy, {
      kind: "slack", directory, sessionId: "fixture-session", agent: MODES[mode].agentMode,
      paths: [fileURLToPath(import.meta.url)], account: "fixture-account", everyTime: true,
    }, "nothing was sent", async ({ save, metadata }) => {
      outcome = save.length || metadata.fileSend.remember.length ? "ask-with-always" : "ask-once";
      return "once";
    });
    return outcome;
  }
  if (assertion === "reply") {
    const route = "/workspace/fixture/opencode2/api/session/fixture/form/fixture/reply";
    return sandboxHostRequest("POST", route, true) ? "refuse" : "run";
  }
  if (assertion === "script-start") return "run";

  const config = rulesFromPermissionConfig({ "*": MODES[mode].approvalMode === "ask" ? "ask" : "allow" });
  if (mode === "Plan") config.push(...rulesFromPermissionConfig({ edit: { "*": "deny", "/home/fixture/.opencode/plan/*": "allow" } }));
  const winning = winningRule(config, assertion.action, assertion.resource);
  assert.ok(winning);
  const event = { action: assertion.action, resources: [assertion.resource], effect: winning.action };
  const registration = { async dispose() {} };
  const stop = await permissionsPlugin.setup({
    options: {},
    mcp: { async transform() { return registration; } },
    tool: { async transform() { return registration; }, async hook() { return registration; } },
    permission: { async hook(_name, evaluate) { evaluate(event); return registration; } },
  });
  await stop();
  return event.effect === "deny" ? "refuse" : event.effect === "allow" ? "run" : assertion.save.length ? "ask-with-always" : "ask-once";
}

function hasKey<T extends object>(value: T, key: PropertyKey): key is keyof T {
  return Object.hasOwn(value, key);
}

test("Desktop and shared approvals differ only in the reviewed action/mode cells", async () => {
  const found: Difference[] = [];
  let cells = 0;
  for (const action of Object.keys(ACTIONS)) {
    if (!hasKey(ACTIONS, action)) continue;
    for (const mode of Object.keys(MODES)) {
      if (!hasKey(MODES, mode)) continue;
      const row = ACTIONS[action];
      const desktop = await desktopOutcome(row, mode);
      const decision = decideToolCall({ ...MODES[mode], effect: row.effect, remembered: false, origin: "model", originAllowed: true });
      const shared = decision === "ask" ? "ask-once" : decision;
      if (desktop !== shared) found.push([action, mode, desktop, shared]);
      cells++;
    }
  }
  assert.equal(cells, 36);
  const expected = KNOWN_DESKTOP_DIFFERENCES.map(([action, mode, desktop, shared, reason]) => {
    assert.match(reason, /^[^\n]+$/);
    return [action, mode, desktop, shared];
  });
  assert.deepEqual(found, expected);
});
