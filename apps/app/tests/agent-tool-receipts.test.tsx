import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { PersonalAgentRequest } from "@openwork/types/den/personal-agents";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { AgentToolReceipts } from "../src/react-app/domains/agents/agent-tool-receipts";
import { distinctToolReceipts, groupToolReceipts, toolReceipt, toolReceiptsSummary } from "../src/react-app/domains/agents/agent-tool-receipts-model";

let ownsDom = false;
let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeAll(() => {
  ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});

afterAll(async () => {
  if (ownsDom) await GlobalRegistrator.unregister();
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
});

const agent = {
  role: "owner" as const,
  agent: { name: "Notes keeper", ownerMemberId: "member-dana" },
  revision: { toolPolicy: { connections: {} } },
};

function request(id: string, toolName: string, toolTitle: string, status: PersonalAgentRequest["status"], connectionName = "Notion"): PersonalAgentRequest {
  return {
    id, agentId: "pag_1", kind: "tool", status,
    requestedBy: { memberId: "member-dana", name: "Dana Reyes" }, requestedByCaller: true,
    runId: null, connectionId: `conn-${connectionName.toLowerCase()}`, connectionName, toolName, toolTitle,
    summary: null, change: null, decidedBy: { memberId: "member-dana", name: "Dana Reyes" },
    decidedAt: "2026-12-01T10:00:00.000Z", createdAt: "2026-12-01T10:00:00.000Z", canDecide: [],
  };
}

const search = request("r1", "notion-search", "Search Notion", "always_allowed");
const create = request("r2", "notion-create-pages", "Create Notion pages", "always_allowed");
const post = request("r3", "post_message", "Post message", "allowed_once", "Slack");
const deny = request("r4", "delete_page", "Delete page", "denied");

describe("agent tool receipts", () => {
  test("answered tool requests that follow each other fold into one run, allowed and denied apart", () => {
    const change = { ...request("c1", "", "", "approved"), kind: "change" as const };
    const pending = request("p1", "notion-update", "Update page", "pending");
    const runs = groupToolReceipts([search, create, post, deny, change, pending, search], (item) => toolReceipt(agent, item), (item) => item.id);
    expect(runs.map((run) => run.kind === "receipts" ? run.receipts.map((receipt) => receipt.request.id) : run.item.id))
      .toEqual([["r1", "r2", "r3"], ["r4"], "c1", "p1", ["r1"]]);
  });

  test("a group reads as its first action and how many more, counting a repeated answer once", () => {
    const rows = distinctToolReceipts([search, create, search, post].map((item) => toolReceipt(agent, item)!));
    expect(rows.map((row) => row.action)).toEqual(["Create Notion pages", "Search Notion", "Post message"]);
    expect(toolReceiptsSummary(rows)).toBe("Allowed Create Notion pages and 2 more");
    expect(toolReceiptsSummary([toolReceipt(agent, deny)!, toolReceipt(agent, { ...deny, id: "r5", toolName: "archive", toolTitle: "Archive" })!]))
      .toBe("Denied Delete page and 1 more");
    expect(toolReceiptsSummary([toolReceipt(agent, search)!])).toBe("Search Notion always allowed");
  });

  test("the grouped pill opens to one row per action with its app and outcome", async () => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const receipts = [search, create, post].map((item) => toolReceipt(agent, item)!);
    await act(async () => root?.render(<AgentToolReceipts agent={agent} receipts={receipts} />));
    const trigger = container.querySelector<HTMLButtonElement>("[data-agent-ask-receipts] button");
    expect(trigger?.textContent).toBe("Allowed Search Notion and 2 more");
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelectorAll("[data-agent-ask-receipts] button [data-agent-connection-logo]").length).toBe(2);
    await act(async () => trigger?.click());
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");
    const rows = [...container.querySelectorAll("li[data-agent-ask]")].map((row) => row.textContent);
    expect(rows).toEqual(["Search NotionAlways", "Create Notion pagesAlways", "Post messageSlackOnce"]);
  });

  test("one answer stays a single pill with its app's logo", async () => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root?.render(<AgentToolReceipts agent={agent} receipts={[toolReceipt(agent, create)!]} />));
    expect(container.querySelector("[data-agent-ask-receipts]")).toBeNull();
    expect(container.querySelector("[data-agent-ask='r2'] [data-agent-connection-logo='conn-notion']")).not.toBeNull();
    expect(container.textContent).toBe("Create Notion pages always allowed");
  });
});
