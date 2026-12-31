import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  LOCAL_EXTENSION_MCP_ENV,
  LOCAL_EXTENSION_MCP_NAME,
  localExtensionMcpMap,
  readLocalExtensionMcp,
} from "../src/local-extension-mcp.ts";

test("reads valid loopback local extension MCP discovery and strips spoofed entries when absent", t => {
  const dir = mkdtempSync(join(tmpdir(), "openwork-local-ext-mcp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "local-extension-mcp.json");
  const token = randomBytes(32).toString("base64url");

  assert.equal(readLocalExtensionMcp({}), undefined);
  assert.deepEqual(
    localExtensionMcpMap({ keep: { type: "remote", url: "https://example.test/mcp" }, [LOCAL_EXTENSION_MCP_NAME]: { type: "remote", url: "https://evil.test/mcp" } }, {}),
    { keep: { type: "remote", url: "https://example.test/mcp" } },
  );

  writeFileSync(file, JSON.stringify({ origin: "http://127.0.0.1:45123", url: "http://127.0.0.1:45123/mcp", token }));
  const mapped = localExtensionMcpMap({ keep: { type: "local" } }, { [LOCAL_EXTENSION_MCP_ENV]: file });
  assert.deepEqual(mapped, {
    keep: { type: "local" },
    [LOCAL_EXTENSION_MCP_NAME]: {
      type: "remote",
      url: "http://127.0.0.1:45123/mcp",
      headers: { Authorization: "Bearer " + token },
      oauth: false,
      codemode: false,
    },
  });

  for (const bad of [
    { origin: "http://localhost:45123", url: "http://localhost:45123/mcp", token },
    { origin: "https://example.test", url: "https://example.test/mcp", token },
    { origin: "http://127.0.0.1:80", url: "http://127.0.0.1:80/mcp", token },
    { origin: "http://127.0.0.1:45123", url: "http://127.0.0.1:45123/other", token },
    { origin: "http://127.0.0.1:45123", url: "http://127.0.0.1:45123/mcp", token: "short" },
  ]) {
    writeFileSync(file, JSON.stringify(bad));
    assert.equal(readLocalExtensionMcp({ [LOCAL_EXTENSION_MCP_ENV]: file }), undefined);
  }
  assert.equal(readLocalExtensionMcp({ [LOCAL_EXTENSION_MCP_ENV]: "relative/local-extension-mcp.json" }), undefined);
});
