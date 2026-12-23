"use client";

import { RotateCcw } from "lucide-react";
import { useState, type ReactNode } from "react";
import { focusRing } from "./lp-demo-ui";

export function DemoFrame({ label, hint, children, tall = false }: { label: string; hint: string; children: ReactNode; tall?: boolean }) {
  const [revision, setRevision] = useState(0);
  return (
    <div className="mt-9" role="group" aria-label={label}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-[13px] text-[var(--lp-body)]">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="font-medium text-[var(--lp-ink)]">Try it · Sample data</span>
          <span>{hint}</span>
        </div>
        <button type="button" onClick={() => setRevision((value) => value + 1)} className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 hover:bg-[var(--lp-tonal)] ${focusRing}`}>
          <RotateCcw size={13} aria-hidden="true" /> Reset demo
        </button>
      </div>
      <div key={revision} className={`isolate flex overflow-hidden rounded-2xl bg-white shadow-[0_0_0_1px_rgba(1,22,39,0.10),0_2px_5px_rgba(1,22,39,0.04),0_28px_60px_-26px_rgba(1,22,39,0.18)] ${tall ? "h-[620px] md:h-[660px]" : ""}`}>
        {children}
      </div>
    </div>
  );
}
