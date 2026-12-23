import { createContext, useContext, useState, type ReactNode } from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router";

type Visit = { key: string; pathname: string };
type Trail = { visits: Visit[]; index: number };
export type HistoryControls = {
  canGoBack: boolean;
  canGoForward: boolean;
  onNavigate: (direction: "back" | "forward") => void;
};

export function recordView(trail: Trail, { key, pathname }: Visit, action: "PUSH" | "POP" | "REPLACE"): Trail {
  const { visits, index } = trail;
  const visit = { key, pathname };
  if (visits[index]?.key === key && visits[index].pathname === pathname) return trail;
  if (!/^\/(?:workspace\/[^/]+\/)?(?:session|settings|extensions|activity|automations|apps|dashboard)(?:\/|$)/.test(pathname)) {
    return visits.length ? { visits: [], index: -1 } : trail;
  }
  if (action === "POP") {
    const target = visits.findIndex(entry => entry.key === key);
    return target < 0 ? { visits: [visit], index: 0 } : { visits, index: target };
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
  const [trail, setTrail] = useState<Trail>({ visits: [], index: -1 });
  const current = recordView(trail, location, action);
  if (current !== trail) setTrail(current);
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
