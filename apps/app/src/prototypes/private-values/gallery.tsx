import { useSyncExternalStore } from "react";
import { ArrowUpRight } from "lucide-react";

import { cn } from "@/lib/utils";

import { GROUPS } from "./case";
import { KIT } from "./kit/registry";
import { CASES as BUILT_CASES } from "./registry";

const CASES = [...BUILT_CASES, ...KIT];
const ADMIN_PROTOTYPE_URL = "http://127.0.0.1:3099/prototypes/private-values";

function currentId() {
  const id = window.location.hash.replace(/^#\/?/, "");
  return CASES.some((entry) => entry.id === id) ? id : CASES[0]?.id ?? "";
}

function subscribeHash(onStoreChange: () => void) {
  window.addEventListener("hashchange", onStoreChange);
  return () => window.removeEventListener("hashchange", onStoreChange);
}

export function Gallery() {
  const id = useSyncExternalStore(subscribeHash, currentId, () => CASES[0]?.id ?? "");
  const active = CASES.find((entry) => entry.id === id);
  const built = BUILT_CASES.filter((entry) => entry.built).length;

  return (
    <div className="flex h-full bg-background text-[13px] text-foreground" data-testid="prototype-gallery">
      <nav aria-label="Cases" className="flex w-64 shrink-0 flex-col border-r border-border">
        <div className="shrink-0 space-y-1 border-b border-border px-5 py-4">
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-medium text-foreground">Private values</span>
            <span className="text-[11px] tabular-nums text-muted-foreground">{built}/{BUILT_CASES.length}</span>
          </div>
          <p className="text-xs leading-4 text-muted-foreground">Organization, team, member, and chat permissions.</p>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3 py-3">
          {GROUPS.map((group) => {
            const entries = CASES.filter((entry) => entry.group === group);
            if (!entries.length) return null;
            return (
              <div key={group} className="flex flex-col gap-0.5">
                <div className="px-2 pb-1 text-xs font-medium text-muted-foreground">{group}</div>
                {entries.map((entry) => (
                  <a
                    key={entry.id}
                    href={`#/${entry.id}`}
                    aria-current={entry.id === id ? "page" : undefined}
                    data-testid={`prototype-nav-${entry.id}`}
                    className={cn(
                      "rounded-lg px-2 py-1.5 leading-5 outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
                      entry.id === id && "bg-muted font-medium",
                      !entry.built && "text-muted-foreground",
                    )}
                  >
                    {entry.title}
                  </a>
                ))}
              </div>
            );
          })}
        </div>
        <div className="shrink-0 border-t border-border px-3 py-2.5">
          <a
            href={ADMIN_PROTOTYPE_URL}
            target="_blank"
            rel="noreferrer"
            className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span>Open Admin prototype</span>
            <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={1.5} />
          </a>
        </div>
      </nav>
      <main className="min-w-0 flex-1 overflow-y-auto" data-testid="prototype-case" data-case={active?.id}>
        {active ? (
          <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-6 px-8 py-6">
            <header className="flex flex-col gap-1">
              <h1 className="text-lg font-medium tracking-tight">{active.title}</h1>
              <p className="max-w-3xl text-sm text-muted-foreground">{active.summary}</p>
            </header>
            <active.Component key={active.id} />
          </div>
        ) : null}
      </main>
    </div>
  );
}
