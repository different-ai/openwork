import { z } from "zod"

function isClientMetadataDocumentUrl(value: string) {
  if (!URL.canParse(value)) return false
  const url = new URL(value)
  return url.protocol === "https:" && url.href === value && !url.username && !url.password && !url.hash && url.pathname !== "/"
}

export const poppyClientIdsSetting = z.preprocess(
  (value) => typeof value === "string" ? value.split(/[\s,]+/).filter(Boolean) : [],
  z.array(z.string().refine(isClientMetadataDocumentUrl, "Expected the exact HTTPS URL of a client metadata document, with a path and no fragment or credentials.")),
)
