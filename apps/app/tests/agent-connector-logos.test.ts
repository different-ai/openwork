import { expect, test } from "bun:test";

import { agentConnectorIdentities, connectorLogoUrls } from "../src/react-app/domains/agents/agent-connection-logo";
import { buildConnectorToolIdentities, type ConnectorToolIdentity } from "../src/react-app/kernel/connector-tool-identity";

const exa: ConnectorToolIdentity = {
  id: "connection:emc_exa", name: "Exa", connectionId: "emc_exa",
  iconUrl: "https://www.google.com/s2/favicons?sz=64&domain=exa.ai", serviceUrl: "https://mcp.exa.ai/mcp", toolNamespace: null,
};
const known = [...buildConnectorToolIdentities({ mcpServers: [], orgConnections: [] }), exa];

test("an agent's connector uses the same logo as in the regular chat, found by its connection", () => {
  expect(connectorLogoUrls(known, "emc_exa", "Exa")[0]).toBe(exa.iconUrl);
  expect(connectorLogoUrls(known, "emc_exa", "Renamed search")[0]).toBe(exa.iconUrl);
});

test("built-in services are found by name, and the bundled logos still apply when nothing else is known", () => {
  expect(connectorLogoUrls(known, "microsoft-365", "Microsoft 365")[0]).toContain("microsoft");
  expect(connectorLogoUrls(known, "google-workspace", "Google Workspace")[0]).toContain("google-workspace");
  expect(connectorLogoUrls(undefined, "emc_slack", "Slack")[0]).toContain("ext-slack");
  expect(connectorLogoUrls(undefined, "emc_unknown", "Internal tool")).toEqual([]);
});

test("OpenWork, Computer and Skills keep their own marks", () => {
  for (const id of ["openwork", "computer", "skills"]) expect(connectorLogoUrls(known, id, id)).toEqual([]);
});

test("the agent transcript's step rows get the connector's logo and address", () => {
  const catalog = { connections: [{ connectionId: "emc_exa", name: "Exa", available: true, blocked: false, onlyChosenTools: false, lockedByOrganization: false, sharedLogin: null, canShareLogin: false, tools: [] }], skills: [] };
  expect(agentConnectorIdentities(catalog, known)).toEqual([{
    id: "mcp:emc_exa", name: "Exa", connectionId: "emc_exa", iconUrl: exa.iconUrl, serviceUrl: exa.serviceUrl, toolNamespace: null,
  }]);
});
