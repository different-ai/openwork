import { z } from "zod"

export const poppyDomainSchema = z.string().refine((domain) => {
  const value = `https://${domain}`
  if (!URL.canParse(value)) return false
  const { host, hostname, port } = new URL(value)
  return host === domain && hostname.includes(".") && !hostname.endsWith(".") && z.regexes.hostname.test(hostname) && port !== "0"
}, "Expected a bare lowercase domain, optionally with a non-default port.")

export const poppyLogoUriSchema = z.string()
  .regex(/^https:\/\/[^/@?#\s\\]+(?:[/?#][^\s\\]*)?$/, "Expected a public HTTPS logo URL.")
  .pipe(z.url())

function unsetWhenBlank<T extends z.ZodType>(schema: T) {
  return z.preprocess((value) => typeof value === "string" && value.trim() === "" ? undefined : value, schema.optional())
}

export const poppyDomainSetting = unsetWhenBlank(poppyDomainSchema)
export const poppyNameSetting = z.preprocess((value) => typeof value === "string" && value.trim() === "" ? undefined : value, z.string().trim().default("OpenWork"))
export const poppyLogoUriSetting = unsetWhenBlank(poppyLogoUriSchema)
