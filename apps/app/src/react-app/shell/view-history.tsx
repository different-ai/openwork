import { createContext, useContext, useState, type ReactNode } from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router";
import { useRemoteHelperScope } from "../domains/session/remote-threads/use-remote-helper-scope";

type Visit = { key: string; pathname: string };
type Trail = { visits: Visit[]; index: number };
export type HistoryControls = {
  canGoBack: boolean;
  canGoForward: boolean;
  onNavigate: (direction: "back" | "forward") => void;
};

export function recordView(trail: Trail, { key, pathname, search }: Visit & { search?: string }, action: "PUSH" | "POP" | "REPLACE"): Trail {
  const { visits, index } = trail;
  const cloud = /^\/cloud-chats\/?$/i.test(pathname);
  const params = cloud ? new URLSearchParams(search) : null;
  const visit = { key, pathname: params ? `/cloud-chats/${JSON.stringify([params.get("chat"), params.get("task")])}` : pathname };
  if (visits[index]?.key === key && visits[index].pathname === visit.pathname) return trail;
  if (!cloud && !/^\/(?:workspace\/[^/]+\/)?(?:session|settings|extensions|activity|automations|apps|dashboard)(?:\/|$)/.test(pathname)) {
    return visits.length ? { visits: [], index: -1 } : trail;
  }
  if (action === "POP") {
    const target = visits.findIndex(entry => entry.key === key);
    if (target < 0) return { visits: [visit], index: 0 };
    // Editing the address directly reuses a key for another page. Record that page, or the trail never settles.
    return { visits: visits[target].pathname === visit.pathname ? visits : visits.map((entry, i) => i === target ? visit : entry), index: target };
  }
  if (action === "REPLACE" && index >= 0) {
    return { visits: visits.map((entry, i) => i === index ? visit : entry), index };
  }
  const next = [...visits.slice(0, index + 1), visit].slice(-200);
  return { visits: next, index: next.length - 1 };
}

export function viewControls({ visits, index }: Trail, go: (delta: number) => void): HistoryControls {
  const current = visits[index]?.pathname;
  let previous = index - 1;
  let next = index + 1;
  while (previous >= 0 && visits[previous].pathname === current) previous--;
  while (next < visits.length && visits[next].pathname === current) next++;
  return {
    canGoBack: previous >= 0,
    canGoForward: next < visits.length,
    onNavigate(direction) {
      const target = direction === "back" ? previous : next;
      if (target >= 0 && target < visits.length) go(target - index);
    },
  };
}

const ViewHistory = createContext<HistoryControls | undefined>(undefined);
export const useViewHistory = () => useContext(ViewHistory);

export function ViewHistoryProvider({ children }: { children: ReactNode }) {
  const location = useLocation();
  const action = useNavigationType();
  const navigate = useNavigate();
  const scope = useRemoteHelperScope();
  const [state, setState] = useState<{ scope: string | null; trail: Trail }>({ scope, trail: { visits: [], index: -1 } });
  const current = recordView(scope === state.scope ? state.trail : { visits: [], index: -1 }, location, action);
  if (current !== state.trail) setState({ scope, trail: current });
  const controls = viewControls(current, delta => void navigate(delta));
  const parent = location.pathname.replace(/\/settings\/ollama\/?$/, "/settings/ai");
  const value = !controls.canGoBack && parent !== location.pathname ? {
    ...controls,
    canGoBack: true,
    onNavigate: (direction: "back" | "forward") => direction === "back"
      ? void navigate(parent, { replace: true, state: location.state })
      : controls.onNavigate(direction),
  } : controls;
  return <ViewHistory.Provider value={value}>{children}</ViewHistory.Provider>;
}
