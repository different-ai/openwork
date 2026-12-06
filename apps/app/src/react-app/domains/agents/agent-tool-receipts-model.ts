import type { PersonalAgentDetail, PersonalAgentRequest } from "@openwork/types/den/personal-agents";

import { t } from "@/i18n";

import { requestConnectionName, requestToolTitle, toolRequestReceipt } from "./agent-permission-words";

export type ToolReceiptOutcome = "always" | "once" | "on" | "denied";

export type ToolReceipt = {
  request: PersonalAgentRequest;
  connectionId: string | null;
  connection: string;
  action: string;
  outcome: ToolReceiptOutcome;
  sentence: string;
};

export type ToolReceiptRun<Item> =
  | { kind: "item"; item: Item }
  | { kind: "receipts"; key: string; receipts: ToolReceipt[] };

type ReceiptAgent = Pick<PersonalAgentDetail, "role"> & {
  agent: Pick<PersonalAgentDetail["agent"], "name" | "ownerMemberId">;
  revision: { toolPolicy: Pick<PersonalAgentDetail["revision"]["toolPolicy"], "connections"> };
};

const ANSWERED = new Set<PersonalAgentRequest["status"]>(["denied", "allowed_once", "used", "always_allowed"]);

export function toolReceipt(agent: ReceiptAgent, request: PersonalAgentRequest): ToolReceipt | null {
  if (request.kind !== "tool" || !ANSWERED.has(request.status)) return null;
  const connection = requestConnectionName(request);
  const connectorAccess = request.connectorAccess === true;
  const turnedOn = connectorAccess && request.status === "always_allowed"
    && (!request.toolName || (request.connectionId !== null && agent.revision.toolPolicy.connections[request.connectionId] === "allow"));
  const byTool = Boolean(request.toolName) || !connectorAccess;
  const deniedByYou = agent.role === "owner" && request.decidedBy?.memberId === agent.agent.ownerMemberId;
  const sentence = turnedOn
    ? t("agents.connector_ask_enabled", { connection, agent: agent.agent.name })
    : toolRequestReceipt(byTool ? request : { ...request, toolTitle: connection }, agent.agent.name, deniedByYou);
  if (!sentence) return null;
  return {
    request,
    connectionId: request.connectionId,
    connection,
    action: byTool ? requestToolTitle(request) : connection,
    outcome: request.status === "denied" ? "denied" : turnedOn ? "on" : request.status === "always_allowed" ? "always" : "once",
    sentence,
  };
}

export function groupToolReceipts<Item>(
  items: readonly Item[],
  receiptOf: (item: Item) => ToolReceipt | null,
  keyOf: (item: Item) => string,
): ToolReceiptRun<Item>[] {
  const runs: ToolReceiptRun<Item>[] = [];
  for (const item of items) {
    const receipt = receiptOf(item);
    const last = runs.at(-1);
    if (!receipt) runs.push({ kind: "item", item });
    else if (last?.kind === "receipts" && (last.receipts[0]?.outcome === "denied") === (receipt.outcome === "denied")) last.receipts.push(receipt);
    else runs.push({ kind: "receipts", key: keyOf(item), receipts: [receipt] });
  }
  return runs;
}

export function distinctToolReceipts(receipts: readonly ToolReceipt[]): ToolReceipt[] {
  const rows = new Map<string, ToolReceipt>();
  for (const receipt of receipts) {
    const key = `${receipt.connectionId ?? receipt.connection}\u0000${receipt.action}\u0000${receipt.outcome}`;
    rows.delete(key);
    rows.set(key, receipt);
  }
  return [...rows.values()];
}

export function toolReceiptsSummary(rows: readonly ToolReceipt[]): string {
  const [first] = rows;
  if (!first) return "";
  if (rows.length === 1) return first.sentence;
  return t(first.outcome === "denied" ? "agents.receipts_denied" : "agents.receipts_allowed", { tool: first.action, count: rows.length - 1 });
}

export function toolReceiptOutcomeLabel(outcome: ToolReceiptOutcome): string {
  switch (outcome) {
    case "always": return t("agents.receipt_outcome_always");
    case "once": return t("agents.receipt_outcome_once");
    case "on": return t("agents.receipt_outcome_on");
    case "denied": return t("agents.receipt_outcome_denied");
  }
}

export function toolReceiptPlace(receipt: Pick<ToolReceipt, "action" | "connection">): string | null {
  return receipt.action.toLowerCase().includes(receipt.connection.toLowerCase()) ? null : receipt.connection;
}
