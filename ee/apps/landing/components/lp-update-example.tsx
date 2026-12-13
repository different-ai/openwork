"use client";

import { Check, ChevronRight, LockKeyhole, Plug } from "lucide-react";
import { useState } from "react";
import { GoogleDriveMark, LinearMark, SlackMark } from "./lp-service-marks";
import { OpenWorkMark } from "./openwork-mark";
import { focusRing } from "./lp-demo-ui";

const connectors = [
  { name: "Google Drive", mark: GoogleDriveMark, action: "Read the invoice spreadsheet", result: "April invoices total $48,200 for the largest client." },
  { name: "Linear", mark: LinearMark, action: "Find completed issues", result: "23 issues closed, including the billing page and faster exports." },
  { name: "Slack", mark: SlackMark, action: "Read the launch thread", result: "The pricing review moved to Thursday." }
];

export function LpUpdateExample() {
  const [selected, setSelected] = useState(connectors[0]);
  const [access, setAccess] = useState<Record<string, boolean>>({ Linear: true, Slack: true });
  const visible = connectors.filter(({ name }) => access[name]);
  const enabled = !!access[selected.name];
  const Mark = selected.mark;
  return (
    <div className="grid w-full text-[13px] leading-5 text-[#18222f] lg:grid-cols-[1.3fr_1fr]">
      <div className="min-w-0 p-5 sm:p-8">
        <div className="flex items-center gap-2 text-xs text-[#586576]"><Plug size={14} /> Manage <ChevronRight size={12} /> Connectors</div>
        <div role="group" aria-label="Choose a connector" className="my-6 flex flex-wrap gap-1.5">
          {connectors.map((item) => (
            <button type="button" key={item.name} aria-pressed={selected === item} onClick={() => setSelected(item)} className={`flex items-center gap-2 rounded-lg px-3 py-2 font-medium hover:bg-[#f4f5f7] aria-pressed:bg-[#e9eef4] ${focusRing}`}>
              <item.mark className="size-4" />{item.name}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-3"><Mark className="size-6" /><h3 className="text-xl font-semibold tracking-tight">{selected.name}</h3></div>
        <p className="mb-5 mt-2 text-[#536174]">Each person signs in with their own account.</p>
        <div className="rounded-xl border border-[#e3e7ec]">
          <div className="border-b border-[#e3e7ec] px-4 py-3 font-medium">Who can use it</div>
          <button type="button" role="switch" aria-checked={enabled} aria-label={`Allow Marketing to use ${selected.name}`} onClick={() => setAccess({ ...access, [selected.name]: !enabled })} className={`flex w-full items-center justify-between gap-2 rounded-b-xl p-4 text-left hover:bg-[#fafbfc] ${focusRing}`}>
            <span><span className="block font-medium">Marketing</span><span className="text-xs text-[#596779]">{enabled ? "Shared with the team" : "Not shared"}</span></span>
            <span className={`flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 ${enabled ? "bg-[var(--lp-ink)]" : "bg-[#a2adbb]"}`}><span className={`size-4 rounded-full bg-white motion-safe:transition-transform ${enabled ? "translate-x-4" : ""}`} /></span>
          </button>
        </div>
        <div className="mt-5 flex items-center gap-2 text-[#596779]"><Check size={15} />{selected.action}</div>
      </div>
      <div className="min-w-0 border-t border-[#e6ebf0] bg-[#f6f8fa] p-5 sm:p-8 lg:border-l lg:border-t-0">
        <div className="flex items-center gap-2 font-medium"><OpenWorkMark className="size-4" /> Desktop · Marketing</div>
        <p className="mb-5 ml-auto mt-6 w-fit rounded-2xl rounded-br-sm bg-white px-4 py-3 text-sm">Draft our weekly update.</p>
        <div aria-live="polite" aria-atomic="true" className="space-y-3">
          {visible.map(({ name, mark: Icon, result }) => (
            <div key={name} className="flex items-start gap-2.5"><Icon className="mt-0.5 size-4 shrink-0" /><p>{result}</p></div>
          ))}
          {visible.length !== connectors.length && <p className="flex items-start gap-2.5 border-t border-[#dfe5ed] pt-3 text-[#536174]"><LockKeyhole className="mt-0.5 shrink-0" size={15} />No access to {connectors.filter(({ name }) => !access[name]).map(({ name }) => name).join(", ")}.</p>}
        </div>
      </div>
    </div>
  );
}
