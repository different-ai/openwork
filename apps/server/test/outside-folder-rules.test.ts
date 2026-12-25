import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { renderOpencodeV2Config } from "../src/managed-opencode-v2.js";
import { engineWorkingFolders, outsideFolderRules } from "../src/outside-folder-rules.js";

const line = (rule: { action: string; resource: string; effect: string }) => `${rule.action} ${rule.resource} ${rule.effect}`;

test("folders outside the workspace ask first, and the folders a person authorized do not", () => {
  const rules = outsideFolderRules({
    workingFolders: ["/data/skills"],
    authorized: { "D:\\Reports\\*": "allow", "/srv/private/*": "deny", "/srv/shared/*": "ask", "/srv/unknown/*": true },
  });
  assert.deepEqual(rules.map(line), [
    "external_directory * ask",
    "external_directory /data/skills/* allow",
    "external_directory D:/Reports/* allow",
    "external_directory /srv/private/* deny",
    "external_directory /srv/shared/* ask",
  ]);
});

test("the engine keeps its own temporary and saved output folders", () => {
  const folders = engineWorkingFolders({ HOME: "/home/a", XDG_DATA_HOME: "/data", TMPDIR: "/scratch", TMP: "/scratch", TEMP: "/scratch" });
  assert.deepEqual(folders, [join("/scratch", "opencode"), join("/data", "opencode", "tool-output"), join("/data", "opencode", "shell")]);
  assert.equal(engineWorkingFolders({ HOME: "/home/a" })[1], join("/home/a", ".local", "share", "opencode", "tool-output"));
});

test("skill folders stay readable, and organization rules come after the authorized folders", () => {
  const rendered = renderOpencodeV2Config({
    providers: [],
    skills: ["/data/skills"],
    outsideFolders: { workingFolders: ["/data/tmp"], authorized: { "/srv/shared/*": "allow" } },
    managedConfig: { skills: ["/opt/acme/skills"], permissions: [{ action: "external_directory", resource: "*", effect: "ask" }] },
    agentPermissionRules: [{ action: "external_directory", resource: "*", effect: "deny", source: "Everyone" }],
  });
  assert.ok(Array.isArray(rendered.permissions));
  assert.deepEqual(rendered.permissions.map(line).filter((rule) => rule.startsWith("external_directory")), [
    "external_directory * ask",
    "external_directory /data/tmp/* allow",
    "external_directory /data/skills/* allow",
    "external_directory /opt/acme/skills/* allow",
    "external_directory /srv/shared/* allow",
    "external_directory * ask",
    "external_directory * ask",
  ]);
});
