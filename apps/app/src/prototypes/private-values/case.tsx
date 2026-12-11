import type { ComponentType } from "react";

export const GROUPS = ["Concept", "In chat", "Organization rules in chat", "Settings", "Components"] as const;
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
  return <p className="text-sm text-muted-foreground">Not built yet.</p>;
}
