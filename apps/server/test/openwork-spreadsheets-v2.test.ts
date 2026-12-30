import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { writeXlsxWorkbook } from "@openwork/workbook";
import { renderOpencodeV2Config } from "../src/managed-opencode-v2.js";
import officeAttachmentsV2 from "../src/opencode-plugins/openwork-office-attachments-v2.js";
import spreadsheetsV2 from "../src/opencode-plugins/openwork-spreadsheets-v2.js";
import { providerSchemaProblems } from "../src/opencode-plugins/provider-safe-tool-schema.js";

type RegisteredTool = {
  name: string;
  description: string;
  input: Record<string, unknown>;
  options: { codemode: boolean };
  execute(input: unknown, call: { signal: AbortSignal; sessionID: string }): Promise<{ content: { type: "text"; text: string }[] }>;
};

type ContextEvent = { system: unknown[]; messages: unknown[] };
type ContextHook = (event: ContextEvent) => Promise<void>;

async function setupSpreadsheets(directory: string) {
  const tools = new Map<string, RegisteredTool>();
  let contextHook: ContextHook | undefined;
  let toolDisposed = false;
  let hookDisposed = false;
  const dispose = await spreadsheetsV2.setup({
    location: { directory },
    tool: {
      async transform(callback) {
        callback({ add: (tool) => tools.set(tool.name, tool) });
        return { async dispose() { toolDisposed = true; tools.clear(); } };
      },
    },
    session: {
      async hook(name, callback) {
        assert.equal(name, "context");
        contextHook = callback;
        return { async dispose() { hookDisposed = true; contextHook = undefined; } };
      },
    },
  });
  return {
    tools,
    get contextHook() { return contextHook; },
    async dispose() {
      await dispose();
      assert.equal(toolDisposed, true);
      assert.equal(hookDisposed, true);
    },
  };
}

test("renderOpencodeV2Config wires spreadsheets and office attachment plugins when provided", () => {
  const spreadsheetsPluginDirectory = "/fixture/spreadsheets-plugin";
  const officeAttachmentsPluginDirectory = "/fixture/office-attachments-plugin";
  const rendered = renderOpencodeV2Config({
    providers: [],
    skills: [],
    spreadsheetsPluginDirectory,
    officeAttachmentsPluginDirectory,
  });
  const plugins = Array.isArray(rendered.plugins) ? rendered.plugins : [];
  assert.deepEqual(plugins, [
    { package: pathToFileURL(spreadsheetsPluginDirectory).href },
    { package: pathToFileURL(officeAttachmentsPluginDirectory).href },
  ]);
});

test("spreadsheets v2 registers provider-safe workbook tools, injects instructions once, and round-trips workbooks", async () => {
  const root = await mkdtemp(join(tmpdir(), "openwork-spreadsheets-v2-"));
  const plugin = await setupSpreadsheets(root);
  try {
    assert.deepEqual([...plugin.tools.keys()].sort(), [
      "spreadsheet_inspect",
      "spreadsheet_read",
      "spreadsheet_write",
    ]);
    for (const tool of plugin.tools.values()) {
      assert.equal(tool.options.codemode, false);
      assert.deepEqual(providerSchemaProblems(tool.input), [], `unsafe schema for ${tool.name}`);
    }

    const event: ContextEvent = { system: [{ type: "text", text: "Base prompt" }], messages: [] };
    assert.ok(plugin.contextHook);
    await plugin.contextHook(event);
    await plugin.contextHook(event);
    const matching = event.system.filter(
      (part) => typeof part === "object" && part !== null && "text" in part && typeof part.text === "string" && part.text.includes("spreadsheet_inspect"),
    );
    assert.equal(matching.length, 1);

    const call = { signal: new AbortController().signal, sessionID: "ses_test" };
    const written = await plugin.tools.get("spreadsheet_write")!.execute({
      path: "customers.xlsx",
      sheets: [{
        name: "Customers",
        rows: [
          ["Customer", "Units", "Revenue"],
          ["Acme", 3, 120],
          ["Total", { formula: "SUM(B2:B2)" }, { formula: "SUM(C2:C2)" }],
        ],
      }],
    }, call);
    const writeSummary = JSON.parse(written.content[0]!.text);
    assert.equal(writeSummary.ok, true);
    assert.equal(writeSummary.path, "customers.xlsx");

    const inspected = await plugin.tools.get("spreadsheet_inspect")!.execute({ path: "customers.xlsx" }, call);
    const inspectSummary = JSON.parse(inspected.content[0]!.text);
    assert.equal(inspectSummary.ok, true);
    assert.equal(inspectSummary.sheets[0].name, "Customers");
    assert.equal(inspectSummary.sheets[0].formulas, 2);

    const read = await plugin.tools.get("spreadsheet_read")!.execute({ path: "customers.xlsx", sheet: "Customers", formulas: true }, call);
    const readText = read.content[0]!.text;
    assert.match(readText, /Acme/);
    assert.match(readText, /SUM\(B2:B2\)/);
  } finally {
    await plugin.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("office attachments v2 normalizes attached .xlsx file and media parts in place without breaking message prototypes", async () => {
  const root = await mkdtemp(join(tmpdir(), "openwork-office-v2-"));
  class EngineMessage {
    constructor(readonly role: string, public content: unknown[]) {}
  }
  let contextHook: ContextHook | undefined;
  let hookDisposed = false;
  const dispose = await officeAttachmentsV2.setup({
    location: { directory: root },
    session: {
      async hook(name, callback) {
        assert.equal(name, "context");
        contextHook = callback;
        return { async dispose() { hookDisposed = true; contextHook = undefined; } };
      },
    },
  });
  try {
    const workbook = await writeXlsxWorkbook([{
      name: "Orders",
      rows: [
        ["Customer", "Units", "Revenue"],
        ["Northwind", 4, 250],
      ],
    }]);
    const base64 = Buffer.from(workbook.bytes).toString("base64");
    const mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    const image = { type: "media", media: { source: { type: "base64", mediaType: "image/png", data: "iVBORw0KGgo=" } } };
    const messages = [
      new EngineMessage("user", [
        { type: "text", text: "Summarize this workbook." },
        { type: "file", uri: `data:${mime};base64,${base64}`, mime, filename: "sales.xlsx" },
        { type: "media", media: { filename: "orders.xlsx", source: { type: "base64", mediaType: mime, data: base64 } } },
        image,
      ]),
    ];
    assert.ok(contextHook);
    await contextHook({ system: [], messages });
    assert.ok(messages[0] instanceof EngineMessage);
    const content = messages[0]!.content as Record<string, unknown>[];
    assert.equal(content[0]!.type, "text");
    assert.equal(content[0]!.text, "Summarize this workbook.");
    for (const index of [1, 2]) {
      assert.equal(content[index]!.type, "text");
      const text = String(content[index]!.text);
      assert.match(text, /worker_relative_path: \.opencode\/openwork\/inbox\/chat-attachments\//);
      assert.match(text, /spreadsheet_inspect and spreadsheet_read/);
      assert.match(text, /Northwind/);
      const match = /worker_relative_path: ([^\n]+)/.exec(text);
      assert.ok(match?.[1]);
      const materialized = join(root, match[1]);
      assert.ok((await stat(materialized)).isFile());
      assert.deepEqual(await readFile(materialized), Buffer.from(workbook.bytes));
    }
    assert.equal(content[3], image);
  } finally {
    await dispose();
    assert.equal(hookDisposed, true);
    await rm(root, { recursive: true, force: true });
  }
});
