import { createExtensionPolicy, type ExtensionPolicy } from "@openwork/types/extension-points";
import { createContext, useContext } from "react";

const operations = ["attachments.pick", "attachments.paste", "attachments.drop", "dictation.start"] as const;
type Operation = typeof operations[number];
type Surface = "session" | "text";
export type DesktopPermission = ExtensionPolicy<{ surface: Surface; operation: Operation }>;
type Check = (surface: Surface, operation: Operation) => boolean;
const unrestricted: Check = () => true;
export const DesktopPermissions = createContext<Check>(unrestricted);

export async function resolveDesktopPermissions(rules: readonly DesktopPermission[]): Promise<Check> {
  if (!rules.length) return unrestricted;
  const policy = createExtensionPolicy<{ surface: Surface; operation: Operation }>(
    { id: "desktop.permission", version: 1, kind: "policy" }, rules,
  );
  const surfaces = ["session", "text"] as const;
  const passed = new Set<string>();
  await Promise.all(surfaces.flatMap(surface => operations.map(async operation => {
    if (await policy.decide({ surface, operation }) === "pass") passed.add(`${surface}:${operation}`);
  })));
  return (surface, operation) => passed.has(`${surface}:${operation}`);
}

export function useComposerPermissions(surface: Surface) {
  const pass = useContext(DesktopPermissions);
  return {
    pick: pass(surface, "attachments.pick"),
    paste: pass(surface, "attachments.paste"),
    drop: pass(surface, "attachments.drop"),
    dictate: pass(surface, "dictation.start"),
  };
}
