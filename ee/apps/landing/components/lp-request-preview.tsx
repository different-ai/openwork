"use client";

import { Check, FileSpreadsheet, LockKeyhole, Route } from "lucide-react";
import { useState } from "react";
import { focusRing } from "./lp-demo-ui";

const outcomes = {
  approved: { label: "Approved", title: "Sent to the provider", detail: "The model receives the prompt and selected rows. Desktop uses the response to update the spreadsheet." },
  restricted: { label: "No model access", title: "Stopped before inference", detail: "This team hasn’t been granted access to the model. Choose an approved model or ask an admin for access." },
  budget: { label: "Budget reached", title: "Paused at the limit", detail: "This example uses a hard limit. No model request is sent until the budget resets or an admin raises it." }
};

type Scenario = keyof typeof outcomes;

export function RequestPreview() {
  const [scenario, setScenario] = useState<Scenario>("approved");
  const result = outcomes[scenario];
  const allowed = scenario === "approved";
  return (
    <div className="w-full text-sm text-[var(--lp-ink)]">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--lp-border)] px-5 py-4 md:px-7">
        <span className="flex items-center gap-2 font-medium"><Route size={16} /> AI Gateway · Request walkthrough</span>
        <div role="group" aria-label="Request scenario" className="flex flex-wrap gap-1.5">
          {(["approved", "restricted", "budget"] as const).map((id) => (
            <button type="button" key={id} aria-pressed={scenario === id} onClick={() => setScenario(id)} className={`rounded-lg px-3 py-2 text-xs font-medium hover:bg-[#f0f4f8] aria-pressed:bg-[var(--lp-ink)] aria-pressed:text-white ${focusRing}`}>
              {outcomes[id].label}
            </button>
          ))}
        </div>
      </div>
      <div className="grid divide-y divide-[var(--lp-border)] md:grid-cols-3 md:divide-x md:divide-y-0" aria-live="polite">
        <div className="p-5 md:p-7">
          <div className="text-xs text-[var(--lp-muted)]">01 · Desktop</div>
          <p className="mt-4 rounded-xl bg-[#f2f5f8] px-4 py-3 leading-5">Check these rows for duplicate invoices.</p>
          <div className="mt-4 flex items-center gap-2 text-xs"><FileSpreadsheet className="text-[#047857]" size={16} />invoices.xlsx · Rows 18 and 42</div>
        </div>
        <div className="p-5 md:p-7">
          <div className="text-xs text-[var(--lp-muted)]">02 · Team policy</div>
          <dl className="mt-3 divide-y divide-[var(--lp-border)] text-[13px]">
            <div className="flex justify-between gap-2 py-2.5"><dt>Team</dt><dd>Finance</dd></div>
            <div className="flex justify-between gap-2 py-2.5"><dt>Model access</dt><dd>{scenario === "restricted" ? "Not granted" : "Allowed"}</dd></div>
            <div className="flex justify-between gap-2 py-2.5"><dt>Monthly spend</dt><dd>{scenario === "budget" ? "$500" : "$310"} of $500</dd></div>
          </dl>
        </div>
        <div className="bg-[#f8fafc] p-5 md:p-7">
          <div className="text-xs text-[var(--lp-muted)]">03 · Result</div>
          <p className="mt-5 flex items-center gap-2 font-medium">{allowed ? <Check className="shrink-0 text-[#047857]" size={17} /> : <LockKeyhole size={16} className="shrink-0" />}{result.title}</p>
          <p className="mt-2 text-[13px] leading-5 text-[var(--lp-body)]">{result.detail}</p>
        </div>
      </div>
    </div>
  );
}
