import type { ReactNode } from "react";

import type { MemberName } from "./case-layout";
import type { Dial, OrgPolicy, Rule, TraceStep } from "../model";

export type DenFrameProps = {
  scope: "everyone" | { team: string };
  tab?: string;
  crumbs?: string[];
  children: ReactNode;
  dirty?: boolean;
  dirtyLabel?: string;
  onSave?: () => void;
  onDiscard?: () => void;
  saved?: string;
  onUndo?: () => void;
};

export type PolicyDialRowProps = {
  label: string;
  state?: ReactNode;
  value: Dial | null;
  inherited?: { dial: Dial; from: string };
  onChange?: (value: Dial | null) => void;
  locked?: boolean;
  onLockedChange?: (locked: boolean) => void;
  lockedBy?: string;
  dials?: Dial[];
  dialLabels?: Partial<Record<Dial, string>>;
  editable?: boolean;
  testId?: string;
};

export type RouteRuleListProps = {
  scopeName: string;
  rules: Rule[];
  inherited?: Array<{ rule: Rule; from: string }>;
  onChange?: (rules: Rule[]) => void;
  editable?: boolean;
  suggestions?: Array<{ pattern: string; label: string }>;
};

export type TryRequestProps = {
  policy: OrgPolicy;
  defaultMember?: MemberName;
  defaultSecret?: string;
  defaultPlace?: string;
  unattended?: boolean;
  compact?: boolean;
};
export type LayerTraceProps = { trace: TraceStep[] };

export type TodayRowsProps = { team?: string | null; editable?: boolean };
