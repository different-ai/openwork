import type { OutputMeta } from "./outputs.ts";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseOutputMeta(value: unknown): Record<string, OutputMeta> | false {
  if (!isRecord(value)) return false;
  const outputMeta: Record<string, OutputMeta> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (
      !isRecord(entry)
      || Object.keys(entry).some((name) => name !== "secret" && name !== "group" && name !== "note")
      || (entry.secret !== undefined && typeof entry.secret !== "boolean")
      || (entry.group !== undefined && typeof entry.group !== "string")
      || (entry.note !== undefined && typeof entry.note !== "string")
    ) return false;
    outputMeta[key] = {
      ...(typeof entry.secret === "boolean" ? { secret: entry.secret } : {}),
      ...(typeof entry.group === "string" ? { group: entry.group } : {}),
      ...(typeof entry.note === "string" ? { note: entry.note } : {}),
    };
  }
  return outputMeta;
}
