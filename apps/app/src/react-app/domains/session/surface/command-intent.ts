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
const script = ["Running a script", "Ran a script"] as const
const wrote = ["Writing a file", "Wrote a file"] as const
const install = ["Installing dependencies", "Installed dependencies"] as const
const inspect = ["Inspecting files", "Inspected files"] as const
const repository = ["Inspecting the repository", "Inspected the repository"] as const

const projectTasks = new Map<string, Label>([
  ["test", tests], ["check", checks], ["build", build], ["lint", lint],
  ["typecheck", types], ["type-check", types], ["check:types", types],
  ["test:unit", ["Running unit tests", "Ran unit tests"]],
  ["test:integration", ["Running integration tests", "Ran integration tests"]],
  ["test:e2e", ["Running end-to-end tests", "Ran end-to-end tests"]],
  ["install", install], ["i", install], ["ci", install], ["add", install],
  ["dev", ["Starting the project", "Started the project"]], ["start", ["Starting the project", "Started the project"]],
])
const packageCommands = /^(?:exec|dlx|x|create|init|publish|link|why|list|ls|outdated|config|store|cache|login|whoami|version|help|-[\w-]*)$/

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
  [/^git\s+commit(?=$|[\s;&|<>])/, ["Committing changes", "Committed changes"]],
  [/^git\s+add(?=$|[\s;&|<>])/, ["Staging changes", "Staged changes"]],
  [/^git\s+push(?=$|[\s;&|<>])/, ["Pushing changes", "Pushed changes"]],
  [/^git\s+(?:fetch|pull)(?=$|[\s;&|<>])/, ["Fetching updates", "Fetched updates"]],
  [/^git\s+(?:switch|checkout|worktree)(?=$|[\s;&|<>])/, ["Switching branches", "Switched branches"]],
  [/^git\s+(?:rebase|merge|cherry-pick|reset|restore|revert)(?=$|[\s;&|<>])/, ["Updating the branch", "Updated the branch"]],
  [/^git\s+stash(?=$|[\s;&|<>])/, ["Setting changes aside", "Set changes aside"]],
  [/^git\s+(?:rev-parse|rev-list|ls-tree|ls-remote|merge-base|remote|config|describe|cat-file|blame|tag|check-ignore)(?=$|[\s;&|<>])/, repository],
  [/^gh\s+pr\s+create(?=$|[\s;&|<>])/, ["Opening a pull request", "Opened a pull request"]],
  [/^gh\s+pr\s+merge(?=$|[\s;&|<>])/, ["Merging a pull request", "Merged a pull request"]],
  [/^gh\s+(?:pr\s+checks|run|workflow)(?=$|[\s;&|<>])/, ["Checking automated checks", "Checked automated checks"]],
  [/^gh\s+pr(?=$|[\s;&|<>])/, ["Checking a pull request", "Checked a pull request"]],
  [/^gh\s+issue(?=$|[\s;&|<>])/, ["Checking an issue", "Checked an issue"]],
  [/^gh(?=$|[\s;&|<>])/, ["Checking GitHub", "Checked GitHub"]],
  [/^(?:cat|tee)\b[^|;&\n]*(?:>|<<)/, wrote],
  [/^(?:echo|printf)\b[^|;&\n]*>>?[\t ]*[^\s&]/, wrote],
  [/^sed\s+-i(?=$|[\s'"])/, ["Editing files", "Edited files"]],
  [/^(?:git\s+grep|rg|grep|ag|ack)(?=$|[\s;&|<>])/, search],
  [/^(?:find|fd)(?=$|[\s;&|<>])/, find],
  [/^(?:ls|tree)(?=$|[\s;&|<>])/, list],
  [/^(?:cat|head|tail|less|more|nl|bat|sed\s+-n)(?=$|[\s;&|<>])/, read],
  [/^pwd(?=$|[\s;&|<>])/, ["Checking the current folder", "Checked the current folder"]],
  [/^(?:stat|file|wc|du|test|\[)(?=$|[\s;&|<>])/, inspect],
  [/^(?:diff|cmp)(?=$|[\s;&|<>])/, ["Comparing files", "Compared files"]],
  [/^(?:(?:python3?\s+-m\s+)?pytest|(?:python3?\s+-m\s+)?unittest|vitest|jest|go\s+test|cargo\s+test|playwright\s+test|bun\s+test)(?=$|[\s;&|<>])/, tests],
  [/^(?:node|tsx)\b[^|;&\n]*\s--test(?=$|[\s;&|<>])/, tests],
  [/^tsc(?=$|[\s;&|<>])/, types],
  [/^(?:eslint|biome\s+lint|ruff\s+check)(?=$|[\s;&|<>])/, lint],
  [/^(?:go|cargo)\s+build(?=$|[\s;&|<>])/, build],
  [/^(?:pip3?|brew|cargo|gem|apt(?:-get)?)\s+(?:install|add)(?=$|[\s;&|<>])/, install],
  [/^mkdir(?=$|[\s;&|<>])/, ["Creating a folder", "Created a folder"]],
  [/^touch(?=$|[\s;&|<>])/, ["Creating a file", "Created a file"]],
  [/^cp(?=$|[\s;&|<>])/, ["Copying files", "Copied files"]],
  [/^mv(?=$|[\s;&|<>])/, ["Moving files", "Moved files"]],
  [/^(?:rm|rmdir|trash)(?=$|[\s;&|<>])/, ["Deleting files", "Deleted files"]],
  [/^(?:tar|zip|unzip|gzip|gunzip)(?=$|[\s;&|<>])/, ["Working with an archive", "Worked with an archive"]],
  [/^(?:curl|wget)(?=$|[\s;&|<>])/, ["Fetching from the web", "Fetched from the web"]],
  [/^sleep(?=$|[\s;&|<>])/, ["Waiting", "Waited"]],
  [/^(?:kill|pkill|killall)(?=$|[\s;&|<>])/, ["Stopping a process", "Stopped a process"]],
  [/^(?:df|which|whereis|type|uname|whoami|hostname|date|uptime|ps|pgrep|lsof|top|env|printenv|sw_vers|sysctl|id)(?=$|[\s;&|<>])/, ["Checking the system", "Checked the system"]],
  [/^(?:ssh|scp|rsync)(?=$|[\s;&|<>])/, ["Working on another computer", "Worked on another computer"]],
  [/^(?:ffmpeg|ffprobe|sips|magick|convert|identify|montage|exiftool)(?=$|[\s;&|<>])/, ["Processing media", "Processed media"]],
  [/^(?:sqlite3|psql|mysql|redis-cli|pscale)(?=$|[\s;&|<>])/, ["Querying a database", "Queried a database"]],
  [/^(?:docker|docker-compose|podman)(?=$|[\s;&|<>])/, ["Working with containers", "Worked with containers"]],
  [/^(?:jq|yq)(?=$|[\s;&|<>])/, ["Reading data", "Read data"]],
  [/^(?:python3?|node|bun|deno|ruby|perl|php|osascript|tsx|ts-node)(?=$|[\s;&|<>])/, script],
  [/^(?:bash|sh|zsh)\s+(?!-l?c\b)\S/, script],
  [/^(?:\.{0,2}\/|~\/)?[\w.@/-]+\.(?:sh|py|mjs|cjs|js|ts|rb)(?=$|[\s;&|<>])/, script],
]

const wrappers: readonly RegExp[] = [
  /^set[\t ]+[-+][-+\w \t]*(?:&&|;|\n)\s*/,
  /^cd[\t ]+(?:"[^"\n]*"|'[^'\n]*'|[^\s;&|]+)[\t ]*(?:&&|;|\n)\s*/,
  /^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"\n]*"|'[^'\n]*'|\$\([^)\n]*\)|[^\s;&|]+)?(?:[\t ]*;[\t ]*|[\t ]+|\n\s*))+/,
  /^(?:env|time|sudo|exec|command|nohup|nice)[\t ]+(?:-\w+[\t ]+)*/,
  /^timeout[\t ]+\S+[\t ]+/,
  /^(?:for|while|until)\b[^\n;]*(?:;|\n)\s*do[\t \n]+/,
  /^(?:bash|sh|zsh)[\t ]+-l?c[\t ]+['"]?/,
  /^(?:\.\/)?node_modules\/\.bin\//,
  /^(?:pnpm\s+exec|npm\s+exec\s+--|bunx|npx)\s+/,
]

function commandLabel(command: string): Label | undefined {
  let body = command.trimStart()
  for (let pass = 0; pass < 8; pass++) {
    const next = wrappers.reduce((text, wrapper) => text.replace(wrapper, ""), body)
    if (next === body) break
    body = next
  }
  const task = /^(?:pnpm|npm|bun|yarn)\s+(?:(?:--filter|--dir|-C|--prefix)\s+\S+\s+|-\w+\s+)*(?:run\s+)?([\w:.-]+)(?=$|[\s;&|'"])/.exec(body)?.[1]
  if (task) {
    const label = projectTasks.get(task)
    if (label) return label
  }
  const program = body.replace(/^git\s+(?:(?:-C|-c)\s+\S+\s+|--no-[\w-]+\s+)+/, "git ")
  const known = commands.find(([pattern]) => pattern.test(program))?.[1]
  if (known) return known
  if (task && !packageCommands.test(task) && /^(?:pnpm|npm|yarn)\s|^bun\s+run\s/.test(body)) return ["Running a project script", "Ran a project script"]
  return undefined
}

export function commandIntent(input: unknown, running: boolean): string | null {
  if (!input || typeof input !== "object") return null
  const command = "command" in input ? input.command : undefined
  const description = "description" in input ? input.description : undefined
  const label = (typeof description === "string" && descriptionLabel(description))
    || (typeof command === "string" && commandLabel(command))
  return label ? label[running ? 0 : 1] : null
}
