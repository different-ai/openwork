import { useCallback } from "react";
import { create } from "zustand";

import { TooltipProvider } from "@/components/ui/tooltip";
import { SidePaneCard, SidePaneTitlebar } from "@/react-app/design-system/side-pane-frame";

type PaneHost = { titlebar: boolean; tabs: HTMLElement | null; body: HTMLElement | null };

type AgentSidePaneStore = {
  hosts: Record<string, PaneHost>;
  setHost: (sessionId: string, host: Partial<PaneHost>) => void;
};

const NO_HOST: PaneHost = { titlebar: false, tabs: null, body: null };

const useAgentSidePaneStore = create<AgentSidePaneStore>()((set) => ({
  hosts: {},
  setHost: (sessionId, host) => set((state) => {
    const current = state.hosts[sessionId] ?? NO_HOST;
    const next = { ...current, ...host };
    if (next.titlebar === current.titlebar && next.tabs === current.tabs && next.body === current.body) return state;
    return { hosts: { ...state.hosts, [sessionId]: next } };
  }),
}));

export function useAgentSidePaneHost(sessionId: string | null): PaneHost | null {
  const host = useAgentSidePaneStore((state) => (sessionId ? state.hosts[sessionId] : undefined));
  return host?.tabs && host.body ? host : null;
}

export function AgentSidePane({ sessionId, titlebar, onClose }: { sessionId: string; titlebar: boolean; onClose: () => void }) {
  const setHost = useAgentSidePaneStore((state) => state.setHost);
  const tabs = useCallback((element: HTMLDivElement | null) => setHost(sessionId, { tabs: element, titlebar }), [sessionId, setHost, titlebar]);
  const body = useCallback((element: HTMLDivElement | null) => setHost(sessionId, { body: element, titlebar }), [sessionId, setHost, titlebar]);
  return (
    <TooltipProvider delay={1000}>
      <div className="flex h-full flex-col" data-agent-side-pane={sessionId}>
        <SidePaneTitlebar titlebar={titlebar} onClose={onClose}>
          <div ref={tabs} data-agent-side-pane-tabs="" className={titlebar ? "flex min-w-0 items-center gap-1 titlebar-no-drag" : "flex min-w-0 flex-1 items-center gap-1"} />
        </SidePaneTitlebar>
        <SidePaneCard titlebar={titlebar} ref={body} />
      </div>
    </TooltipProvider>
  );
}
