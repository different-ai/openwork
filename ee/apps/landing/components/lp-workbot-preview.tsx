"use client";

import { useState } from "react";
import { CalendarDays, Mail, Monitor, ChevronDown, FileText } from "lucide-react";
import { LpCopyButton } from "./lp-copy";
import { OpenWorkMark } from "./openwork-mark";
import { focusRing } from "./lp-demo-ui";

const starter = "Turn these notes into next steps: two April invoices might be duplicates. Finance needs a corrected total by Friday.";

const examples = [
  {
    title: "Ask in a browser",
    where: "Workbot",
    time: "9:15 AM",
    question: starter,
    starter,
    answer: "Compare the two invoice numbers, dates and amounts. Confirm any duplicate with Finance, then send the revised total by Friday.",
    source: "Pasted notes · No apps needed",
    evidence: "Two April invoices might be duplicates. Finance needs a corrected total by Friday.",
    icon: FileText,
    note: "Copy this example, open Workbot and paste it into chat.",
    link: "/docs/workbot/overview",
    action: "Browser guide"
  },
  {
    title: "Check a file",
    where: "Workbot",
    time: "9:18 AM",
    question: "Check invoices.xlsx on my laptop. Are those rows identical?",
    starter: "Compare these two invoice rows using only the text here: A: invoice 123, $240, May 2. B: invoice 123, $240, May 9. What matches, what differs, and what should I verify before calling them duplicates?",
    answer: "Rows 18 and 42 have the same client, date, invoice number and amount. I left the spreadsheet unchanged.",
    source: "Connected laptop · Read only",
    evidence: "invoices.xlsx · Rows 18 and 42 · April 12 · Invoice #1042 · $1,800 each",
    icon: Monitor,
    note: "Your computer must be online. Link it in Desktop and grant access to the folder first.",
    link: "/roadmap#across-apps",
    action: "See remote sessions"
  },
  {
    title: "Get a heads-up",
    where: "My bot in Slack",
    time: "10:30 AM",
    question: "",
    answer: "Your supplier call is at 11. They asked for a corrected April total on Friday. That email is still waiting for a reply.",
    source: "Calendar and email · Meeting prep",
    evidence: "Friday, 4:20 PM — Could you confirm the revised April total before our 11 AM call?",
    icon: CalendarDays,
    note: "My bot is rolling out. It needs a linked Slack account and the sources you choose. It flags the request without replying for you.",
    link: "/docs/workbot/my-bot",
    action: "Read the My bot setup guide"
  }
];

export function WorkbotPreview() {
  const [selected, setSelected] = useState(examples[0]);
  const Icon = selected.icon;
  return (
    <div className="rounded-[24px] bg-[var(--lp-tonal)] p-3 sm:p-6">
      <div role="group" aria-label="Workbot examples" className="mb-5 grid grid-cols-3 items-stretch gap-1 sm:flex sm:gap-1.5">
        {examples.map((example) => (
          <button key={example.title} type="button" aria-pressed={selected === example} onClick={() => setSelected(example)}
            className={`rounded-xl px-1 py-2 text-xs font-medium sm:rounded-full sm:px-3 sm:text-[13px] text-[var(--lp-body)] hover:bg-white aria-pressed:bg-[var(--lp-ink)] aria-pressed:text-white ${focusRing}`}>
            {example.title}
          </button>
        ))}
      </div>
      <div aria-live="polite" aria-atomic="true">
        <div className="min-h-[260px] rounded-2xl bg-white p-5 text-[15px] leading-6 shadow-[0_1px_4px_rgba(1,22,39,0.06)] sm:p-6">
          <div className="flex items-center gap-2 text-sm font-medium">
            <OpenWorkMark className="size-5" />{selected.where}
            <span className="ml-auto text-xs font-normal text-[var(--lp-muted)]">{selected.time}</span>
          </div>
          {selected.question ? <p className="ml-auto mt-6 w-fit max-w-[90%] rounded-2xl rounded-br-sm bg-[var(--lp-tonal)] px-4 py-2.5">{selected.question}</p> : (
            <div className="mt-6 flex items-center gap-2 text-sm font-medium"><Mail size={16} aria-hidden="true" />Before your next meeting</div>
          )}
          <p className="mt-5">{selected.answer}</p>
          <details key={selected.title} className="group mt-4 text-[13px] text-[var(--lp-body)]">
            <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md py-1 hover:text-[var(--lp-ink)] [&::-webkit-details-marker]:hidden">
              <Icon className="size-4 shrink-0" />{selected.source}<ChevronDown size={14} className="shrink-0 group-open:rotate-180" />
            </summary>
            <p className="mt-2 rounded-lg bg-[#f7f8fa] p-3 leading-5">{selected.evidence}</p>
          </details>
        </div>
      </div>
      <div className="mx-2 mt-4 flex flex-wrap items-center gap-x-4 gap-y-3">
        <p className="flex-[1_1_13rem] text-[13px] leading-5 text-[var(--lp-body)]">
          {selected.note} <a href={selected.link} className="font-medium underline underline-offset-4">{selected.action}</a>
        </p>
        {selected.starter ? (
          <LpCopyButton key={selected.title} value={selected.starter} label="Copy starter prompt" variant="secondary" />
        ) : null}
      </div>
    </div>
  );
}
