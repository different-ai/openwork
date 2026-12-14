type Label = readonly [running: string, complete: string]

const tests = ["Running tests", "Ran tests"] as const
const checks = ["Running project checks", "Ran project checks"] as const
const build = ["Building the project", "Ran a build"] as const
const lint = ["Checking code style", "Checked code style"] as const
const types = ["Checking types", "Checked types"] as const
const status = ["Checking repository status", "Checked repository status"] as const
const changes = ["Reviewing changes", "Reviewed changes"] as const
const history = ["Reviewing commit history", "Reviewed commit history"] as const
const list = ["Listing files", "Listed files"] as const
const find = ["Finding files", "Found files"] as const
const read = ["Reading files", "Read files"] as const
const search = ["Searching code", "Searched code"] as const

const projectTasks = new Map<string, Label>([
  ["test", tests], ["check", checks], ["build", build], ["lint", lint],
  ["typecheck", types], ["type-check", types], ["check:types", types],
  ["test:unit", ["Running unit tests", "Ran unit tests"]],
  ["test:integration", ["Running integration tests", "Ran integration tests"]],
  ["test:e2e", ["Running end-to-end tests", "Ran end-to-end tests"]],
])

function descriptionLabel(description: string): Label | undefined {
  const text = description.trim().toLowerCase().replace(/\.$/, "")
  const suite = /^(?:run|running) (?:the )?(unit|integration|end-to-end|smoke|regression|focused|targeted) tests(?: suite)?$/.exec(text)?.[1]
  if (suite) return [`Running ${suite} tests`, `Ran ${suite} tests`]
  if (/^check (?:the )?(?:repo|repository|working tree) (?:status|state)$/.test(text)) return status
  if (/^review (?:the )?(?:staged|unstaged) changes$/.test(text)) {
    return text.includes("unstaged")
      ? ["Reviewing unstaged changes", "Reviewed unstaged changes"]
      : ["Reviewing staged changes", "Reviewed staged changes"]
  }
  if (/^(?:inspect|read|review) (?:the )?(?:package manifest|project configuration)$/.test(text)) {
    return text.endsWith("package manifest")
      ? ["Inspecting the package manifest", "Inspected the package manifest"]
      : ["Inspecting project configuration", "Inspected project configuration"]
  }
  if (/^search (?:the )?(?:code|codebase|source code) for tests$/.test(text)) return ["Searching for tests", "Searched for tests"]
  return undefined
}

const commands: ReadonlyArray<readonly [RegExp, Label]> = [
  [/^git\s+status(?=$|[\s;&|<>])/, status],
  [/^git\s+diff\s+(?:--staged|--cached)(?=\s|$)/, ["Reviewing staged changes", "Reviewed staged changes"]],
  [/^git\s+diff(?=$|[\s;&|<>])/, changes],
  [/^git\s+(?:log|reflog)(?=$|[\s;&|<>])/, history],
  [/^git\s+show(?=$|[\s;&|<>])/, ["Inspecting a commit", "Inspected a commit"]],
  [/^git\s+branch(?=$|[\s;&|<>])/, ["Inspecting branches", "Inspected branches"]],
  [/^git\s+ls-files(?=$|[\s;&|<>])/, ["Listing tracked files", "Listed tracked files"]],
  [/^(?:git\s+grep|rg|grep|ag|ack)(?=$|[\s;&|<>])/, search],
  [/^(?:find|fd)(?=$|[\s;&|<>])/, find],
  [/^(?:ls|tree)(?=$|[\s;&|<>])/, list],
  [/^(?:cat|head|tail|less|more|sed\s+-n)(?=$|[\s;&|<>])/, read],
  [/^pwd(?=$|[\s;&|<>])/, ["Checking the current folder", "Checked the current folder"]],
  [/^(?:stat|file|wc|du)(?=$|[\s;&|<>])/, ["Inspecting files", "Inspected files"]],
  [/^(?:(?:python3?\s+-m\s+)?pytest|(?:python3?\s+-m\s+)?unittest|vitest|jest|go\s+test|cargo\s+test|playwright\s+test)(?=$|[\s;&|<>])/, tests],
  [/^tsc(?=$|[\s;&|<>])/, types],
  [/^(?:eslint|biome\s+lint|ruff\s+check)(?=$|[\s;&|<>])/, lint],
  [/^(?:go|cargo)\s+build(?=$|[\s;&|<>])/, build],
]

function commandLabel(command: string): Label | undefined {
  const body = command.trimStart()
    .replace(/^cd[\t ]+(?:"[^"\n]*"|'[^'\n]*'|[^\s;&|]+)[\t ]*&&[\t ]*/, "")
    .replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"\n]*"|'[^'\n]*'|[^\s;&|]+)?[\t ]+)*/, "")
  const task = /^(?:pnpm|npm|bun|yarn)\s+(?:(?:--filter|--dir|-C)\s+\S+\s+)*(?:run\s+)?([\w:-]+)(?=$|[\s;&|])/.exec(body)?.[1]
  if (task) {
    const label = projectTasks.get(task)
    if (label) return label
  }
  const program = body.replace(/^(?:pnpm\s+exec|npm\s+exec\s+--|bunx|npx)\s+/, "")
  return commands.find(([pattern]) => pattern.test(program))?.[1]
}

export function commandIntent(input: unknown, running: boolean): string | null {
  if (!input || typeof input !== "object") return null
  const command = "command" in input ? input.command : undefined
  const description = "description" in input ? input.description : undefined
  const label = (typeof description === "string" && descriptionLabel(description))
    || (typeof command === "string" && commandLabel(command))
  return label ? label[running ? 0 : 1] : null
}
