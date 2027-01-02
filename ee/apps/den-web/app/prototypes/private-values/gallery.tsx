"use client";

import { ArrowUpRight } from "lucide-react";
import { useEffect, useState } from "react";

import { TooltipProvider } from "../../(den)/_components/ui/tooltip";
import { GROUPS } from "./case";
import { KIT } from "./_kit/registry";
import { CASES as BUILT_CASES } from "./registry";

const CASES = [...BUILT_CASES, ...KIT];
const DESKTOP_PROTOTYPE_URL = "http://127.0.0.1:5199/private-values-prototype.html";

function currentId() {
  const id = window.location.hash.replace(/^#\/?/, "");
  return CASES.some((entry) => entry.id === id) ? id : CASES[0]?.id ?? "";
}

export function Gallery() {
  const [id, setId] = useState(CASES[0]?.id ?? "");
  useEffect(() => {
    const onHash = () => setId(currentId());
    onHash();
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const active = CASES.find((entry) => entry.id === id);
  const built = BUILT_CASES.filter((entry) => entry.built).length;

  return (
    <TooltipProvider>
      <div className="flex h-screen bg-[var(--dls-surface)] text-[13px] text-[var(--dls-text-primary)]" data-testid="prototype-gallery">
        <nav aria-label="Cases" className="flex w-64 shrink-0 flex-col gap-4 overflow-y-auto border-r border-[var(--dls-border)] px-3 py-4">
          <div className="flex flex-col gap-0.5 px-2">
            <div className="text-[14px] font-semibold tracking-tight text-[var(--dls-text-primary)]">Private values</div>
            <div className="text-[12px] leading-4 text-[var(--dls-text-secondary)]">Org → team → member → chat</div>
            <div className="mt-0.5 text-[11px] leading-4 text-[var(--dls-text-secondary)]/80">Admin prototype · {built} of {BUILT_CASES.length} built</div>
          </div>
          {GROUPS.map((group) => {
            const entries = CASES.filter((entry) => entry.group === group);
            if (!entries.length) return null;
            return (
              <div key={group} className="flex flex-col gap-0.5">
                <div className="px-2 pb-1 text-[12px] font-medium text-[var(--dls-text-secondary)]">{group}</div>
                {entries.map((entry) => (
                  <a
                    key={entry.id}
                    href={`#/${entry.id}`}
                    aria-current={entry.id === id ? "page" : undefined}
                    data-testid={`prototype-nav-${entry.id}`}
                    className={`rounded-lg px-2 py-1.5 leading-5 outline-none transition-colors hover:bg-[var(--dls-hover)] focus-visible:ring-2 focus-visible:ring-[var(--dls-accent)] ${entry.id === id ? "bg-[var(--dls-hover)] font-medium text-[var(--dls-text-primary)]" : ""} ${entry.built ? "" : "text-[var(--dls-text-secondary)]"}`}
                  >
                    {entry.title}
                  </a>
                ))}
              </div>
            );
          })}
          <div className="border-t border-[var(--dls-border)] pt-3">
            <a
              href={DESKTOP_PROTOTYPE_URL}
              target="_blank"
              rel="noreferrer"
              className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-[12px] text-[var(--dls-text-secondary)] outline-none transition-colors hover:bg-[var(--dls-hover)] hover:text-[var(--dls-text-primary)] focus-visible:ring-2 focus-visible:ring-[var(--dls-accent)]"
            >
              <span>Open Desktop prototype</span>
              <ArrowUpRight className="size-3.5 shrink-0" strokeWidth={1.6} aria-hidden="true" />
            </a>
          </div>
        </nav>
        <main className="min-w-0 flex-1 overflow-y-auto" data-testid="prototype-case" data-case={active?.id}>
          {active ? (
            <div className="mx-auto flex w-full max-w-[1180px] flex-col gap-6 px-8 py-6">
              <header className="flex flex-col gap-1">
                <h1 className="text-[18px] font-semibold tracking-tight text-[var(--dls-text-primary)]">{active.title}</h1>
                <p className="max-w-3xl text-[13px] leading-5 text-[var(--dls-text-secondary)]">{active.summary}</p>
              </header>
              <active.Component key={active.id} />
            </div>
          ) : null}
        </main>
      </div>
    </TooltipProvider>
  );
}
