import { t } from "@/i18n";

type Label = readonly [runningKey: string, completeKey: string]

const tests = ["command_activity.running_tests", "command_activity.ran_tests"] as const
const checks = ["command_activity.running_project_checks", "command_activity.ran_project_checks"] as const
const build = ["command_activity.building_the_project", "command_activity.ran_a_build"] as const
const lint = ["command_activity.checking_code_style", "command_activity.checked_code_style"] as const
const types = ["command_activity.checking_types", "command_activity.checked_types"] as const
const status = ["command_activity.checking_repository_status", "command_activity.checked_repository_status"] as const
const changes = ["command_activity.reviewing_changes", "command_activity.reviewed_changes"] as const
const history = ["command_activity.reviewing_commit_history", "command_activity.reviewed_commit_history"] as const
const list = ["command_activity.listing_files", "command_activity.listed_files"] as const
const find = ["command_activity.finding_files", "command_activity.found_files"] as const
const read = ["command_activity.reading_files", "command_activity.read_files"] as const
const search = ["command_activity.searching_code", "command_activity.searched_code"] as const
const script = ["command_activity.running_a_script", "command_activity.ran_a_script"] as const
const wrote = ["command_activity.writing_a_file", "command_activity.wrote_a_file"] as const
const install = ["command_activity.installing_dependencies", "command_activity.installed_dependencies"] as const
const inspect = ["command_activity.inspecting_files", "command_activity.inspected_files"] as const
const repository = ["command_activity.inspecting_the_repository", "command_activity.inspected_the_repository"] as const

const projectTasks = new Map<string, Label>([
  ["test", tests], ["check", checks], ["build", build], ["lint", lint],
  ["typecheck", types], ["type-check", types], ["check:types", types],
  ["test:unit", ["command_activity.running_unit_tests", "command_activity.ran_unit_tests"]],
  ["test:integration", ["command_activity.running_integration_tests", "command_activity.ran_integration_tests"]],
  ["test:e2e", ["command_activity.running_end_to_end_tests", "command_activity.ran_end_to_end_tests"]],
  ["install", install], ["i", install], ["ci", install], ["add", install],
  ["dev", ["command_activity.starting_the_project", "command_activity.started_the_project"]], ["start", ["command_activity.starting_the_project", "command_activity.started_the_project"]],
])
const packageCommands = /^(?:exec|dlx|x|create|init|publish|link|why|list|ls|outdated|config|store|cache|login|whoami|version|help|-[\w-]*)$/

const suites: ReadonlyArray<readonly [RegExp, Label]> = [
  [/^(?:run|running) (?:the )?unit tests(?: suite)?$/, ["command_activity.running_unit_tests", "command_activity.ran_unit_tests"]],
  [/^(?:run|running) (?:the )?integration tests(?: suite)?$/, ["command_activity.running_integration_tests", "command_activity.ran_integration_tests"]],
  [/^(?:run|running) (?:the )?end-to-end tests(?: suite)?$/, ["command_activity.running_end_to_end_tests", "command_activity.ran_end_to_end_tests"]],
  [/^(?:run|running) (?:the )?smoke tests(?: suite)?$/, ["command_activity.running_smoke_tests", "command_activity.ran_smoke_tests"]],
  [/^(?:run|running) (?:the )?regression tests(?: suite)?$/, ["command_activity.running_regression_tests", "command_activity.ran_regression_tests"]],
  [/^(?:run|running) (?:the )?focused tests(?: suite)?$/, ["command_activity.running_focused_tests", "command_activity.ran_focused_tests"]],
  [/^(?:run|running) (?:the )?targeted tests(?: suite)?$/, ["command_activity.running_targeted_tests", "command_activity.ran_targeted_tests"]],
]

function descriptionLabel(description: string): Label | undefined {
  const text = description.trim().toLowerCase().replace(/\.$/, "")
  const suite = suites.find(([pattern]) => pattern.test(text))?.[1]
  if (suite) return suite
  if (/^check (?:the )?(?:repo|repository|working tree) (?:status|state)$/.test(text)) return status
  if (/^review (?:the )?(?:staged|unstaged) changes$/.test(text)) {
    return text.includes("unstaged")
      ? ["command_activity.reviewing_unstaged_changes", "command_activity.reviewed_unstaged_changes"]
      : ["command_activity.reviewing_staged_changes", "command_activity.reviewed_staged_changes"]
  }
  if (/^(?:inspect|read|review) (?:the )?(?:package manifest|project configuration)$/.test(text)) {
    return text.endsWith("package manifest")
      ? ["command_activity.inspecting_the_package_manifest", "command_activity.inspected_the_package_manifest"]
      : ["command_activity.inspecting_project_configuration", "command_activity.inspected_project_configuration"]
  }
  if (/^search (?:the )?(?:code|codebase|source code) for tests$/.test(text)) return ["command_activity.searching_for_tests", "command_activity.searched_for_tests"]
  return undefined
}

const commands: ReadonlyArray<readonly [RegExp, Label]> = [
  [/^git\s+status(?=$|[\s;&|<>])/, status],
  [/^git\s+diff\s+(?:--staged|--cached)(?=\s|$)/, ["command_activity.reviewing_staged_changes", "command_activity.reviewed_staged_changes"]],
  [/^git\s+diff(?=$|[\s;&|<>])/, changes],
  [/^git\s+(?:log|reflog)(?=$|[\s;&|<>])/, history],
  [/^git\s+show(?=$|[\s;&|<>])/, ["command_activity.inspecting_a_commit", "command_activity.inspected_a_commit"]],
  [/^git\s+branch(?=$|[\s;&|<>])/, ["command_activity.inspecting_branches", "command_activity.inspected_branches"]],
  [/^git\s+ls-files(?=$|[\s;&|<>])/, ["command_activity.listing_tracked_files", "command_activity.listed_tracked_files"]],
  [/^git\s+commit(?=$|[\s;&|<>])/, ["command_activity.committing_changes", "command_activity.committed_changes"]],
  [/^git\s+add(?=$|[\s;&|<>])/, ["command_activity.staging_changes", "command_activity.staged_changes"]],
  [/^git\s+push(?=$|[\s;&|<>])/, ["command_activity.pushing_changes", "command_activity.pushed_changes"]],
  [/^git\s+(?:fetch|pull)(?=$|[\s;&|<>])/, ["command_activity.fetching_updates", "command_activity.fetched_updates"]],
  [/^git\s+(?:switch|checkout|worktree)(?=$|[\s;&|<>])/, ["command_activity.switching_branches", "command_activity.switched_branches"]],
  [/^git\s+(?:rebase|merge|cherry-pick|reset|restore|revert)(?=$|[\s;&|<>])/, ["command_activity.updating_the_branch", "command_activity.updated_the_branch"]],
  [/^git\s+stash(?=$|[\s;&|<>])/, ["command_activity.setting_changes_aside", "command_activity.set_changes_aside"]],
  [/^git\s+(?:rev-parse|rev-list|ls-tree|ls-remote|merge-base|remote|config|describe|cat-file|blame|tag|check-ignore)(?=$|[\s;&|<>])/, repository],
  [/^gh\s+pr\s+create(?=$|[\s;&|<>])/, ["command_activity.opening_a_pull_request", "command_activity.opened_a_pull_request"]],
  [/^gh\s+pr\s+merge(?=$|[\s;&|<>])/, ["command_activity.merging_a_pull_request", "command_activity.merged_a_pull_request"]],
  [/^gh\s+(?:pr\s+checks|run|workflow)(?=$|[\s;&|<>])/, ["command_activity.checking_automated_checks", "command_activity.checked_automated_checks"]],
  [/^gh\s+pr(?=$|[\s;&|<>])/, ["command_activity.checking_a_pull_request", "command_activity.checked_a_pull_request"]],
  [/^gh\s+issue(?=$|[\s;&|<>])/, ["command_activity.checking_an_issue", "command_activity.checked_an_issue"]],
  [/^gh(?=$|[\s;&|<>])/, ["command_activity.checking_github", "command_activity.checked_github"]],
  [/^(?:cat|tee)\b[^|;&\n]*(?:>|<<)/, wrote],
  [/^(?:echo|printf)\b[^|;&\n]*>>?[\t ]*[^\s&]/, wrote],
  [/^sed\s+-i(?=$|[\s'"])/, ["command_activity.editing_files", "command_activity.edited_files"]],
  [/^(?:git\s+grep|rg|grep|ag|ack)(?=$|[\s;&|<>])/, search],
  [/^(?:find|fd)(?=$|[\s;&|<>])/, find],
  [/^(?:ls|tree)(?=$|[\s;&|<>])/, list],
  [/^(?:cat|head|tail|less|more|nl|bat|sed\s+-n)(?=$|[\s;&|<>])/, read],
  [/^pwd(?=$|[\s;&|<>])/, ["command_activity.checking_the_current_folder", "command_activity.checked_the_current_folder"]],
  [/^(?:stat|file|wc|du|test|\[)(?=$|[\s;&|<>])/, inspect],
  [/^(?:diff|cmp)(?=$|[\s;&|<>])/, ["command_activity.comparing_files", "command_activity.compared_files"]],
  [/^(?:(?:python3?\s+-m\s+)?pytest|(?:python3?\s+-m\s+)?unittest|vitest|jest|go\s+test|cargo\s+test|playwright\s+test|bun\s+test)(?=$|[\s;&|<>])/, tests],
  [/^(?:node|tsx)\b[^|;&\n]*\s--test(?=$|[\s;&|<>])/, tests],
  [/^tsc(?=$|[\s;&|<>])/, types],
  [/^(?:eslint|biome\s+lint|ruff\s+check)(?=$|[\s;&|<>])/, lint],
  [/^(?:go|cargo)\s+build(?=$|[\s;&|<>])/, build],
  [/^(?:pip3?|brew|cargo|gem|apt(?:-get)?)\s+(?:install|add)(?=$|[\s;&|<>])/, install],
  [/^mkdir(?=$|[\s;&|<>])/, ["command_activity.creating_a_folder", "command_activity.created_a_folder"]],
  [/^touch(?=$|[\s;&|<>])/, ["command_activity.creating_a_file", "command_activity.created_a_file"]],
  [/^cp(?=$|[\s;&|<>])/, ["command_activity.copying_files", "command_activity.copied_files"]],
  [/^mv(?=$|[\s;&|<>])/, ["command_activity.moving_files", "command_activity.moved_files"]],
  [/^(?:rm|rmdir|trash)(?=$|[\s;&|<>])/, ["command_activity.deleting_files", "command_activity.deleted_files"]],
  [/^(?:tar|zip|unzip|gzip|gunzip)(?=$|[\s;&|<>])/, ["command_activity.working_with_an_archive", "command_activity.worked_with_an_archive"]],
  [/^(?:curl|wget)(?=$|[\s;&|<>])/, ["command_activity.fetching_from_the_web", "command_activity.fetched_from_the_web"]],
  [/^sleep(?=$|[\s;&|<>])/, ["command_activity.waiting", "command_activity.waited"]],
  [/^(?:kill|pkill|killall)(?=$|[\s;&|<>])/, ["command_activity.stopping_a_process", "command_activity.stopped_a_process"]],
  [/^(?:df|which|whereis|type|uname|whoami|hostname|date|uptime|ps|pgrep|lsof|top|env|printenv|sw_vers|sysctl|id)(?=$|[\s;&|<>])/, ["command_activity.checking_the_system", "command_activity.checked_the_system"]],
  [/^(?:ssh|scp|rsync)(?=$|[\s;&|<>])/, ["command_activity.working_on_another_computer", "command_activity.worked_on_another_computer"]],
  [/^(?:ffmpeg|ffprobe|sips|magick|convert|identify|montage|exiftool)(?=$|[\s;&|<>])/, ["command_activity.processing_media", "command_activity.processed_media"]],
  [/^(?:sqlite3|psql|mysql|redis-cli|pscale)(?=$|[\s;&|<>])/, ["command_activity.querying_a_database", "command_activity.queried_a_database"]],
  [/^(?:docker|docker-compose|podman)(?=$|[\s;&|<>])/, ["command_activity.working_with_containers", "command_activity.worked_with_containers"]],
  [/^(?:jq|yq)(?=$|[\s;&|<>])/, ["command_activity.reading_data", "command_activity.read_data"]],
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
  if (task && !packageCommands.test(task) && /^(?:pnpm|npm|yarn)\s|^bun\s+run\s/.test(body)) return ["command_activity.running_a_project_script", "command_activity.ran_a_project_script"]
  return undefined
}

export function commandIntentKey(input: unknown, running: boolean): string | null {
  if (!input || typeof input !== "object") return null
  const command = "command" in input ? input.command : undefined
  const description = "description" in input ? input.description : undefined
  const label = (typeof description === "string" && descriptionLabel(description))
    || (typeof command === "string" && commandLabel(command))
  return label ? label[running ? 0 : 1] : null
}

export function commandIntent(input: unknown, running: boolean): string | null {
  const key = commandIntentKey(input, running)
  return key ? t(key) : null
}
