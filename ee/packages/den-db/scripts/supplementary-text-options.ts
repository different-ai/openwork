import type { SupplementaryTextRepairOptions } from "../src/schema-repairs.ts"

export function supplementaryTextRepairOptionsFromEnv(source: NodeJS.ProcessEnv = process.env): SupplementaryTextRepairOptions {
  return {
    writersStopped: source.DEN_DB_UTF8MB4_WRITERS_STOPPED === "1",
    decodeFoldedRows: source.DEN_DB_UTF8MB4_DECODE_FOLDED === "1",
  }
}
