import type { ComponentType } from "react";

export const GROUPS = ["Today", "Rules", "Check", "Components"] as const;
export type CaseGroup = (typeof GROUPS)[number];

export type CaseDef = {
  id: string;
  group: CaseGroup;
  title: string;
  summary: string;
  built: boolean;
  Component: ComponentType;
};

export function defineCase(definition: CaseDef): CaseDef {
  return definition;
}

export function Unbuilt() {
  return <p className="text-[13px] text-[var(--dls-text-secondary)]">Not built yet.</p>;
}
