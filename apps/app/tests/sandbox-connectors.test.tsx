/** @jsxImportSource react */
import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { createOpenworkServerClient, type OpenworkSandboxConnectorsResponse } from "@/app/lib/openwork-server";
import { SandboxConnectors, sandboxConnectorsWith } from "@/react-app/domains/settings/panels/sandbox-connectors";

const client = createOpenworkServerClient({ baseUrl: "http://127.0.0.1:1" });
const crm = { name: "acme-crm", url: "https://crm.example.com/mcp", allowed: false };
const wiki = { name: "wiki", url: "https://wiki.example.com/mcp", allowed: true };

function render(data: OpenworkSandboxConnectorsResponse | null, enabled = true) {
  const queries = new QueryClient();
  queries.setQueryData(["openwork-server", client.baseUrl, "ws", "sandbox-connectors"], data);
  return renderToStaticMarkup(<QueryClientProvider client={queries}><SandboxConnectors client={client} workspaceId="ws" enabled={enabled} /></QueryClientProvider>);
}

test("Force lists each connector with its own switch and address", () => {
  const html = render({ access: "allowed", connectors: [crm, wiki] });
  expect(html).toContain("Acme Crm");
  expect(html).toContain("crm.example.com");
  expect(html).toContain('aria-label="Use Acme Crm with Force OpenWork Sandbox"');
  expect(html.match(/aria-checked="false"/g)).toHaveLength(1);
  expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
  expect(render({ access: "allowed", connectors: [] })).toContain("No connectors to turn on.");
});

test("an organization requirement is explained, and an unavailable feature shows nothing", () => {
  const managed = render({ access: "organization", connectors: [] });
  expect(managed).toContain("Your organization keeps connectors off");
  expect(managed).not.toContain('role="switch"');
  for (const html of [render({ access: "off", connectors: [] }), render(null), render({ access: "allowed", connectors: [crm] }, false)]) expect(html).toBe("");
});

test("a pending choice changes only the matching connector and address", () => {
  const data = { access: "allowed", connectors: [crm, wiki] } satisfies OpenworkSandboxConnectorsResponse;
  expect(sandboxConnectorsWith(data, { ...crm, allowed: true })?.connectors).toEqual([{ ...crm, allowed: true }, wiki]);
  expect(sandboxConnectorsWith(data, { ...crm, url: "https://moved.example.com/mcp", allowed: true })?.connectors).toEqual([crm, wiki]);
  expect(sandboxConnectorsWith(null, crm)).toBeNull();
});
