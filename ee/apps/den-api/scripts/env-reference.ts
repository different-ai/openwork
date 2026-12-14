import { readFileSync, writeFileSync } from "node:fs"
import { z } from "zod"
import { DEN_API_ENV_GROUPS, EnvSchema } from "../src/env-schema.js"

const text = z.string().trim().min(1).regex(/^[^\r\n]+$/)
const setting = z.strictObject({
  name: z.string().regex(/^[A-Z][A-Z0-9_]*\*?$/),
  category: z.enum(["infrastructure", "capability", "rollout", "entitlement", "policy", "tuning", "compatibility", "build"]),
  owner: z.enum(["operator", "platform", "engineering", "release"]),
  omitted: text,
  purpose: text,
  note: text.optional(),
})
const sections = z.record(text, z.array(setting).min(1))
const inventory = z.strictObject({ apply: text, schema: z.record(text, sections), otherReaders: sections })
const titles = {
  core: "Core",
  optionalCapabilities: "Optional capabilities",
  hostedServices: "Hosted services",
  compatibilityAndBuild: "Compatibility and build",
  internalTuning: "Internal tuning",
} satisfies Record<keyof typeof DEN_API_ENV_GROUPS, string>

export const referencePath = new URL("../env-reference.md", import.meta.url)
export const metadata: unknown = JSON.parse(readFileSync(new URL("../env-reference.json", import.meta.url), "utf8"))

export function validateInventory(input: unknown) {
  const data = inventory.parse(input)
  const expected = new Map<string, string>()
  for (const [group, names] of Object.entries(DEN_API_ENV_GROUPS)) {
    for (const name of names) expected.set(name, group)
  }
  const seen = new Set<string>()
  function check(name: string, group: string | undefined) {
    if (seen.has(name)) throw new Error(`Duplicate setting: ${name}`)
    if (expected.get(name) !== group) throw new Error(`Wrong group for ${name}: expected ${expected.get(name) ?? "otherReaders"}`)
    seen.add(name)
  }
  for (const [group, topics] of Object.entries(data.schema)) {
    if (!Object.hasOwn(titles, group)) throw new Error(`Unknown schema group: ${group}`)
    for (const row of Object.values(topics).flat()) check(row.name, group)
  }
  for (const row of Object.values(data.otherReaders).flat()) check(row.name, undefined)
  for (const name of Object.keys(EnvSchema.shape)) {
    if (!expected.has(name) || !seen.has(name)) throw new Error(`Undocumented schema input: ${name}`)
  }
  return data
}

function cell(value: string) {
  return value.replaceAll("|", "\\|").replaceAll("<", "&lt;")
}

function table(rows: z.infer<typeof sections>, linkReader = false) {
  const lines = ["| Setting | Owner / kind | If omitted | Purpose and caveats |", "| --- | --- | --- | --- |"]
  for (const [reader, settings] of Object.entries(rows)) {
    for (const row of settings) {
      const key = `\`${row.name}\``
      const name = linkReader ? `[${key}](${reader})` : key
      const description = cell(row.purpose) + (row.note ? `. ${cell(row.note)}` : "")
      lines.push(`| ${name} | ${row.owner} / ${row.category} | ${cell(row.omitted)} | ${description} |`)
    }
  }
  return lines.join("\n")
}

export function renderReference(input: unknown) {
  const { apply, schema, otherReaders } = validateInventory(input)
  const lines = [
    "# Den API environment reference",
    "<!-- Generated with pnpm --filter @openwork-ee/den-api env:reference:write. Edit env-reference.json, not this file. -->",
    "**Start with MySQL and one organization.** Set `DEN_BASE_URL`, `DATABASE_URL`, `BETTER_AUTH_SECRET` and `DEN_DB_ENCRYPTION_KEY`. Use two independent secrets, at least 32 characters each. Keep the encryption key across upgrades. Set `DEN_BOOTSTRAP_ADMIN_EMAILS` for the first administrator. For private code-based setup, also supply a one-time code or its file. Leave the rest unset unless the installation needs it.",
    "[Example](.env.example) · [Ownership audit](config-audit.md) · [Machine-readable inventory](env-reference.json) · [Schema](src/env-schema.ts) · [Parser](src/env.ts)",
    `${apply} Defaults describe absent variables, not empty strings or overrides supplied by Helm, Compose or a hosting platform.`,
    "Owner means who normally sets the value: **operator** for installation choices, **platform** for service infrastructure, **release** for build and distribution, **engineering** for internal behavior and tests. A group is not an access rule. **No reader** means no downstream Den API use was found, not permission to remove the setting.",
  ]
  const groups = Object.entries(titles)
  const index = groups.map(([key, title]) => {
    const count = Object.values(schema[key]).flat().length
    return `[${title} (${count})](#${title.toLowerCase().replaceAll(" ", "-")})`
  })
  lines.push([...index, "[Other readers](#other-readers)"].join(" · "))
  for (const [key, title] of groups) {
    lines.push(`## ${title}`)
    for (const [topic, rows] of Object.entries(schema[key])) {
      lines.push(`### ${topic}`, table({ [topic]: rows }))
    }
  }
  lines.push("## Other readers", "These inputs are read outside `EnvSchema`. Follow a setting to its reader. A wildcard denotes a family, not a literal variable. Shared libraries and dynamically constructed names need separate review.", table(otherReaders, true))
  return lines.join("\n\n") + "\n"
}

if (import.meta.main) writeFileSync(referencePath, renderReference(metadata))
