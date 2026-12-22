import { z } from "zod"

export const COMPUTER_SIZES = ["small", "medium", "large"] as const
export type ComputerSize = (typeof COMPUTER_SIZES)[number]
export const computerSizeSchema = z.enum(COMPUTER_SIZES).meta({ ref: "ComputerSize" })

export function isComputerSize(value: unknown): value is ComputerSize {
  return COMPUTER_SIZES.some((size) => size === value)
}

export const computerSizeOptionSchema = z.object({
  size: computerSizeSchema,
  available: z.boolean(),
  cpu: z.number().nullable(),
  memoryGb: z.number().nullable(),
  diskGb: z.number().nullable(),
}).meta({ ref: "ComputerSizeOption" })
export type ComputerSizeOption = z.infer<typeof computerSizeOptionSchema>

export const computerSizesResponseSchema = z.object({
  sizes: z.array(computerSizeOptionSchema),
}).meta({ ref: "ComputerSizesResponse" })
export type ComputerSizesResponse = z.infer<typeof computerSizesResponseSchema>
