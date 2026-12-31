import { expect, test } from "bun:test";
import type { DenExternalMcpPreset } from "../src/app/lib/den";
import {
  connectorReturnPath, connectorSetupMode, connectorUrlKey, localConnectorDirectory, presetForConnector, reviewLocalConnectors,
} from "../src/react-app/kernel/connector-setup";

const presets: DenExternalMcpPreset[] = [
  { presetId: "linear", displayName: "Linear", description: "", url: "https://mcp.linear.app/mcp", authType: "oauth" },
  { presetId: "context7", displayName: "Context7", description: "", url: "https://mcp.context7.com/mcp", authType: "none" },
  { presetId: "keyed", displayName: "Keyed", description: "", url: "https://keyed.example/mcp", authType: "apikey" },
  { presetId: "slack", displayName: "Slack", description: "", url: "https://mcp.slack.com/mcp", authType: "oauth", requiresOAuthClient: true },
];

test("only a signed-out, unmanaged desktop chooses where a connector is used", () => {
  const options = [true, false];
  const choosing = options.flatMap(desktop => options.flatMap(signedOut => options.flatMap(managed =>
    connectorSetupMode({ desktop, signedOut, managed }) === "choose" ? [{ desktop, signedOut, managed }] : [])));
  expect(choosing).toEqual([{ desktop: true, signedOut: true, managed: false }]);
});

test("a signed-out person sees the built-in connectors that are not on this computer yet", () => {
  expect(localConnectorDirectory(["notion"]).map(entry => entry.serverName)).toEqual(["linear", "sentry", "stripe", "context7"]);
});

test("signing in resumes the connector the person picked", () => {
  expect(connectorReturnPath("/workspace/ws/extensions", "linear")).toBe("/workspace/ws/extensions?add=connection&connector=linear");
  expect(connectorReturnPath("/extensions")).toBe("/extensions?add=connection");
  expect(presetForConnector("linear", presets)?.presetId).toBe("linear");
  expect(presetForConnector("unknown", presets)).toBeUndefined();
});

test("an address that could carry a secret is never matched", () => {
  expect(connectorUrlKey("https://MCP.linear.app/mcp/")).toBe("mcp.linear.app/mcp");
  for (const url of ["https://mcp.linear.app/mcp?key=secret", "https://user:pass@mcp.linear.app/mcp", "http://mcp.linear.app/mcp", "https://mcp.linear.app/mcp#token", "not a url"]) {
    expect(connectorUrlKey(url)).toBeNull();
  }
});

test("the review offers only connectors the account supports, once, and exposes no local values", () => {
  const review = reviewLocalConnectors({
    presets,
    connections: [{ url: "https://mcp.context7.com/mcp/" }],
    servers: [
      { name: "my-linear", config: { type: "remote", url: "https://mcp.linear.app/mcp", headers: { Authorization: "private-token" } } },
      { name: "linear-again", config: { type: "remote", url: "https://mcp.linear.app/mcp/" } },
      { name: "context7", config: { type: "remote", url: "https://mcp.context7.com/mcp" } },
      { name: "keyed", config: { type: "remote", url: "https://keyed.example/mcp" } },
      { name: "slack", config: { type: "remote", url: "https://mcp.slack.com/mcp" } },
      { name: "hosted", config: { type: "remote", url: "https://hooks.example/private-path/mcp" } },
      { name: "files", config: { type: "local", command: ["files", "--token", "private-token"] } },
      { name: "openwork-cloud", config: { type: "remote", url: "https://api.example/mcp" } },
    ],
  });
  expect(review.map(item => [item.name, item.preset?.presetId])).toEqual([
    ["my-linear", "linear"], ["keyed", undefined], ["slack", undefined], ["hosted", undefined], ["files", undefined],
  ]);
  expect(JSON.stringify(review)).not.toContain("private");
});
