import { CliError } from "./io.ts"

const USD = /^(0|[1-9]\d*)(\.\d{1,6})?$/
const MICROS_PER_DOLLAR = 1_000_000

/** A dollar amount as the person typed it ("50", "$50", "12.50"), as the plain decimal the API takes. */
export function usdAmount(value: string): string {
  const amount = value.trim().replace(/^\$/, "")
  if (!USD.test(amount)) throw new CliError("usage", `"${value}" is not a dollar amount. Use a number such as 50 or 12.50.`)
  return amount
}

/** Millionths of a dollar, which is how the API stores an agent's budget. */
export function usdToMicros(value: string): number {
  const [whole = "0", fraction = ""] = usdAmount(value).split(".")
  const micros = Number(whole) * MICROS_PER_DOLLAR + Number(fraction.padEnd(6, "0"))
  if (!Number.isSafeInteger(micros)) throw new CliError("usage", `"${value}" is too large.`)
  return micros
}

export function microsToUsd(micros: number): string {
  return `$${(micros / MICROS_PER_DOLLAR).toFixed(2)}`
}
