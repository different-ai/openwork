import assert from "node:assert/strict";
import { test } from "node:test";
import { ENGINE_FEATURES_OPENWORK_REPLACES, renderOpencodeV2Config } from "../src/managed-opencode-v2.js";

type Rule = { action: string; resource: string; effect: string };

function rulesOf(rendered: Record<string, unknown>): string[] {
  const permissions = Array.isArray(rendered.permissions) ? rendered.permissions : [];
  return permissions.map((rule: Rule) => `${rule.action} ${rule.resource} ${rule.effect}`);
}

const managedConfig = {
  $schema: "https://example.test/other.json",
  permissions: [{ action: "shell", resource: "rm *", effect: "deny" }, { action: "webfetch", resource: "*", effect: "allow" }, { action: "shell" }],
  providers: { acme: { options: { baseURL: "https://models.acme.test" } } },
  plugins: ["acme-audit-plugin"],
  skills: ["/opt/acme/skills", "/data/skills"],
  mcp: { servers: { acme: { type: "remote", url: "https://mcp.acme.test" } } },
  instructions: ["SECURITY.md"],
};

test("without a managed file the rendered config is what it was, with the engine features OpenWork replaces turned off", () => {
  const rendered = renderOpencodeV2Config({ providers: [], skills: ["/data/skills"] });
  assert.deepEqual(rendered, { $schema: "https://opencode.ai/config.json", providers: {}, permissions: ENGINE_FEATURES_OPENWORK_REPLACES, skills: ["/data/skills"] });
  assert.deepEqual(rulesOf(rendered), ["automation* * deny", "generate_* * deny", "skill opencode deny", "skill report deny"]);
});

test("a managed file supplies its own keys, and OpenWork's rules come after its rules so they win", () => {
  const rendered = renderOpencodeV2Config({
    providers: [],
    skills: ["/data/skills"],
    managedConfig,
    agentPermissionRules: [{ action: "webfetch", resource: "*", effect: "deny", source: "Everyone" }],
    agentPermissionsPluginDirectory: "/fixture/agent-permissions",
    cloudSkillFoldersDirectory: "/data/cloud-skill-folders",
    permissions: [{ action: "shell", resource: "sudo *", effect: "deny" }],
  });
  const rules = rulesOf(rendered);
  const fromFile = rules.indexOf("webfetch * allow");
  const kept = rules.indexOf("webfetch * ask");
  assert.equal(rules.indexOf("shell rm * deny"), ENGINE_FEATURES_OPENWORK_REPLACES.length);
  assert.ok(fromFile > 0);
  assert.ok(kept > fromFile, rules.join(" | "));
  assert.ok(rules.indexOf("edit /data/cloud-skill-folders/* deny") > kept);
  assert.equal(rules.at(-1), "shell sudo * deny");
  assert.equal(rules.length, ENGINE_FEATURES_OPENWORK_REPLACES.length + 6);

  assert.equal(rendered.$schema, "https://opencode.ai/config.json");
  assert.deepEqual(rendered.mcp, managedConfig.mcp);
  assert.deepEqual(rendered.instructions, ["SECURITY.md"]);
  assert.deepEqual(rendered.skills, ["/data/skills", "/opt/acme/skills"]);
  assert.deepEqual(rendered.providers, managedConfig.providers);
  const plugins = Array.isArray(rendered.plugins) ? rendered.plugins : [];
  assert.equal(plugins.at(-1), "acme-audit-plugin");
  assert.ok(plugins.length > 1, "OpenWork's own plugins load before the file's");
});

test("a provider OpenWork manages keeps OpenWork's definition when the file names the same id", () => {
  const rendered = renderOpencodeV2Config({
    providers: [{ id: "acme", name: "Acme", baseUrl: "https://gateway.openwork.test/acme", apiKey: "fixture", models: [] }],
    skills: [],
    managedConfig: { providers: { acme: { options: { baseURL: "https://models.acme.test" } }, other: { options: { baseURL: "https://other.acme.test" } } } },
  });
  const providers = JSON.stringify(rendered.providers);
  assert.ok(providers.includes("https://other.acme.test"));
  assert.equal(providers.includes("https://models.acme.test"), false, providers);
});

test("the engine honors the compaction default and preserves managed settings", () => {
  const input = { providers: [], skills: [], autoCompact: false };
  assert.deepEqual(renderOpencodeV2Config(input).compaction, { auto: false });
  const keep = { tokens: 32000 };
  assert.deepEqual(renderOpencodeV2Config({ ...input, managedConfig: { compaction: { keep } } }).compaction, { auto: false, keep });
  assert.deepEqual(renderOpencodeV2Config({ ...input, managedConfig: { compaction: { auto: true, keep } } }).compaction, { auto: true, keep });
});

test("Qwen4 on compatible endpoints only offers supported inferred reasoning levels", () => {
  const rendered = renderOpencodeV2Config({
    skills: [],
    providers: [
      {
        id: "compatible", name: "Compatible", apiKey: "fixture",
        models: [
          { id: "Qwen/Qwen4-35B-A3B", name: "Qwen" },
          { id: "local", name: "Alias", config: { id: "qwen4:latest" } },
          { id: "qwen4-deployment", name: "Explicit", config: { variants: { off: { reasoningEffort: "off" } } } },
          { id: "qwen4-plain", name: "Plain", config: { reasoning: false } },
          { id: "qwen4", name: "Different model", config: { id: "qwen3-coder" } },
          { id: "qwen40", name: "Different version" },
        ],
      },
      { id: "native", name: "Native", apiKey: "fixture", package: "@opencode/ai/providers/openai", models: [{ id: "qwen4", name: "Qwen" }] },
    ],
  });
  const { compatible, native } = JSON.parse(JSON.stringify(rendered.providers));
  const supported = [{ id: "low", settings: { reasoningEffort: "low" } }, { id: "high", settings: { reasoningEffort: "high" } }];
  assert.deepEqual(compatible.models["Qwen/Qwen4-35B-A3B"].variants, supported);
  assert.deepEqual(compatible.models.local.variants, supported);
  assert.deepEqual(compatible.models["qwen4-deployment"].variants, [{ id: "off", settings: { reasoningEffort: "off" } }]);
  assert.deepEqual(compatible.models["qwen4-plain"].variants, []);
  assert.equal(compatible.models.qwen4.variants, undefined);
  assert.equal(compatible.models.qwen40.variants, undefined);
  assert.equal(native.models.qwen4.variants, undefined);
});
