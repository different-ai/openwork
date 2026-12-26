import { typeId } from "@openwork-ee/utils/typeid"
import { z } from "zod"

const code = z.string().regex(/^[0-9a-f]{32}$/)
const cursor = z.int().nonnegative()

const terminalData = (max: number) =>
  z.string().refine((data) => data.length <= max, `Terminal data exceeds ${max} UTF-16 code units.`)

export const terminalHostSchema = z.strictObject({
  code,
  ack: cursor,
  output: z.strictObject({
    seq: z.int().positive(),
    data: terminalData(16_384),
  }).optional(),
  stop: z.boolean().optional(),
  renew: z.literal(true).optional(),
})

const clientFields = {
  computerId: typeId.schema("remoteDevice"),
  code,
  after: cursor,
}
const cols = z.int().min(20).max(500)
const rows = z.int().min(5).max(200)

export const terminalClientSchema = z.union([
  z.strictObject({ ...clientFields, action: z.never().optional() }),
  z.strictObject({ ...clientFields, action: z.literal("open"), cols: cols.optional(), rows: rows.optional() }),
  z.strictObject({ ...clientFields, action: z.literal("input"), data: terminalData(4_096) }),
  z.strictObject({ ...clientFields, action: z.literal("resize"), cols, rows }),
  z.strictObject({ ...clientFields, action: z.enum(["close", "detach"]) }),
])
