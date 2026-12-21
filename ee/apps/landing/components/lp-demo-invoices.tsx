"use client";

import { ArrowLeft, ChartNoAxesColumn } from "lucide-react";
import { useState } from "react";
import { focusRing } from "./lp-demo-ui";

export const invoiceClients = [
  { name: "Acme Corp", count: 14, amount: 48200 },
  { name: "Northwind", count: 9, amount: 31750 },
  { name: "Globex", count: 11, amount: 22400 },
  { name: "Initech", count: 6, amount: 9900 }
];

export const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

export function InvoiceSheet({ onChart }: { onChart: () => void }) {
  const [byCount, setByCount] = useState(false);
  const rows = byCount ? [...invoiceClients].sort((a, b) => b.count - a.count) : invoiceClients;
  return (
    <div className="min-w-0 overflow-auto p-3 text-[12px] text-[#334155]">
      <div className="mb-4 flex items-center justify-between gap-2">
        <span className="font-medium">Totals by client</span>
        <select aria-label="Sort clients by" className={`rounded-md border border-[#e3e6eb] bg-white p-1.5 ${focusRing}`} value={byCount ? "count" : "amount"} onChange={(event) => setByCount(event.target.value === "count")}>
          <option value="amount">Total ↓</option>
          <option value="count">Invoices ↓</option>
        </select>
      </div>
      <table className="w-full border-collapse text-right tabular-nums [&_td]:border [&_td]:border-[#e4e8ed] [&_td]:px-2 [&_td]:py-2 [&_th]:border [&_th]:border-[#e4e8ed] [&_th]:p-2 [&_th]:font-medium">
        <caption className="sr-only">Four largest clients by invoice amount</caption>
        <thead className="bg-[#f3f6f8]"><tr><th className="text-left">Client</th><th>Invoices</th><th>Total</th></tr></thead>
        <tbody>{rows.map((client) => (
          <tr key={client.name}><th scope="row" className="text-left">{client.name}</th><td>{client.count}</td><td>{dollars.format(client.amount)}</td></tr>
        ))}</tbody>
      </table>
      <p className="mt-3 text-xs text-[#586576]">Top four clients · 203 source rows</p>
      <button type="button" onClick={onChart} className={`mt-5 inline-flex items-center gap-2 rounded-lg bg-[var(--lp-ink)] px-3 py-2 font-medium text-white ${focusRing}`}>
        <ChartNoAxesColumn size={14} /> Open dashboard
      </button>
    </div>
  );
}

export function InvoiceArtifactCard({ onOpen }: { onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className={`flex items-center gap-3 rounded-xl px-3.5 py-3 text-left shadow-[0_0_0_1px_rgba(1,22,39,0.1)] hover:bg-[#FAFBFC] ${focusRing}`}>
      <span aria-hidden="true" className="flex size-8 shrink-0 items-end justify-center gap-0.5 rounded-lg bg-[#eef3ff] pb-2">
        {invoiceClients.map((client) => (
          <span key={client.name} className="w-1 rounded-t-sm bg-[#345dd4]" style={{ height: 18 * client.amount / invoiceClients[0].amount }} />
        ))}
      </span>
      <span className="flex flex-1 flex-col">
        <span className="text-[13px] font-medium text-[#111827]">Invoices by client</span>
        <span className="text-xs text-[#6B7280]">Interactive artifact</span>
      </span>
      <span className="text-xs text-[#374151]">Open</span>
    </button>
  );
}

export function InvoiceArtifact({ onBack }: { onBack: () => void }) {
  const [metric, setMetric] = useState<"amount" | "count">("amount");
  const [selected, setSelected] = useState(invoiceClients[0]);
  const max = Math.max(...invoiceClients.map((client) => client[metric]));

  return (
    <section aria-label="Invoice artifact" className="min-h-0 flex-1 overflow-y-auto text-[#111827]">
      <div className="flex h-12 items-center gap-3 border-b border-[#F0F1F3] px-4 text-[13px]">
        <button type="button" className={`inline-flex items-center gap-2 rounded-md py-1.5 ${focusRing}`} onClick={onBack}>
          <ArrowLeft size={15} aria-hidden="true" /> Back to chat
        </button>
        <span className="ml-auto flex items-center gap-1.5 text-[#4B5563]"><ChartNoAxesColumn size={15} aria-hidden="true" /> Artifacts</span>
      </div>
      <div className="mx-auto max-w-[640px] px-4 py-5 sm:px-8 sm:py-10">
        <h3 className="text-xl font-semibold tracking-tight sm:text-2xl">Invoices by client</h3>
        <p className="mt-1 text-xs text-[#596375]">Top 4 by amount · invoices.xlsx · Sample data</p>
        <div role="group" aria-label="Compare clients by" className="mt-5 inline-flex rounded-lg bg-[#f0f2f5] p-1 text-xs">
          {(["amount", "count"] as const).map((value) => (
            <button type="button" key={value} aria-pressed={metric === value} onClick={() => setMetric(value)} className={`rounded-md px-3 py-2 font-medium aria-pressed:bg-white aria-pressed:shadow-sm ${focusRing}`}>
              {value === "amount" ? "Amount" : "Invoice count"}
            </button>
          ))}
        </div>
        <div role="group" aria-label="Inspect a client" className="my-4 grid gap-1">
          {invoiceClients.map((client) => (
            <button key={client.name} type="button" aria-pressed={client === selected} onClick={() => setSelected(client)} className={`rounded-lg px-2 py-2 text-[13px] hover:bg-[#f5f7fa] aria-pressed:bg-[#eff4ff] ${focusRing}`}>
              <span className="flex justify-between gap-2"><span>{client.name}</span><span className="font-medium tabular-nums">{metric === "amount" ? dollars.format(client.amount) : client.count}</span></span>
              <span className="mt-1.5 block h-2 rounded-sm bg-[#e6eaf0]">
                <span className={`block h-full rounded-sm motion-safe:transition-[width] ${client === selected ? "bg-[#315cd4]" : "bg-[#89a6e8]"}`} style={{ width: `${100 * client[metric] / max}%` }} />
              </span>
            </button>
          ))}
        </div>
        <div aria-live="polite" className="border-t border-[#e5e7eb] pt-3 text-[13px] leading-5">
          <strong className="font-semibold">{selected.name}</strong> · {selected.count} invoices totaling {dollars.format(selected.amount)}
          <p className="text-[#4B5563]">Average invoice: {dollars.format(selected.amount / selected.count)}</p>
        </div>
      </div>
    </section>
  );
}
