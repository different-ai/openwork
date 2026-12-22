import { shellQuote } from "./shell.js";

type SearchArgs = {
  path: string;
  pattern: string;
  limit?: number;
  hidden?: boolean;
  caseSensitive?: boolean;
  literal?: boolean;
  include?: string;
};

const globFiles = `
matches_glob() {
  remaining_path=$1
  remaining_pattern=$2
  retry_path=
  retry_pattern=
  while :; do
    if [ -z "$remaining_path" ] && [ -z "$remaining_pattern" ]; then return 0; fi
    case "$remaining_pattern" in
      '**') return 0 ;;
      '**/'*)
        remaining_pattern=\${remaining_pattern#*/}
        retry_path=$remaining_path
        retry_pattern=$remaining_pattern
        continue ;;
    esac
    if [ -n "$remaining_path" ] && [ -n "$remaining_pattern" ]; then
      case "\${remaining_path%%/*}" in
        \${remaining_pattern%%/*})
          case "$remaining_path" in */*) remaining_path=\${remaining_path#*/} ;; *) remaining_path= ;; esac
          case "$remaining_pattern" in */*) remaining_pattern=\${remaining_pattern#*/} ;; *) remaining_pattern= ;; esac
          continue ;;
      esac
    fi
    case "$retry_path" in */*) retry_path=\${retry_path#*/} ;; *) return 1 ;; esac
    remaining_path=$retry_path
    remaining_pattern=$retry_pattern
  done
}
for file do
  if matches_glob "\${file#"\${search_root%/}/"}" "$search_pattern"; then
    printf '%s\\n' "$file" || exit 3
  fi
done`;

export function searchCommand(name: "glob" | "grep", args: SearchArgs): string {
  const setup = `export LC_ALL=C
export search_root=${shellQuote(args.path)} search_pattern=${shellQuote(args.pattern)}
[ -d "$search_root" ] || exit 2`;
  const bound = `| { head -n ${shellQuote(String((args.limit ?? 100) + 1))}; cat >/dev/null; } | { head -c 32001; cat >/dev/null; }`;
  const traverse = (find: string) => `{ find "$search_root" ${find} || printf '%s\\n' 'Search traversal failed.' >&2; } ${bound}`;
  if (name === "glob") {
    if (args.pattern.endsWith("/")) return setup;
    const parts = args.pattern.split("/");
    const depth = parts.includes("**") ? "" : `-maxdepth ${parts.length} `;
    const hidden = args.hidden ? "" : "-mindepth 1 -name '.*' -prune -o ";
    return `${setup}\n${traverse(`${depth}${hidden}-type f -exec sh -c ${shellQuote(globFiles)} sh '{}' +`)}`;
  }

  const options = `${args.literal ? "-F" : "-E"}${args.caseSensitive === false ? " -i" : ""}`;
  const include = args.include ? ` -name ${shellQuote(args.include)}` : "";
  const grepFiles = `if grep ${options} -nH -e "$search_pattern" "$@"; then
  exit 0
else
  status=$?
  [ "$status" -eq 1 ] && exit 0
  printf '%s\\n' 'Could not search files.' >&2
  exit 3
fi`;
  return `${setup}
if diagnostic=$(grep ${options} -e "$search_pattern" 2>&1 >/dev/null <<'SEARCH_PROBE'
probe
SEARCH_PROBE
); then
  status=0
else
  status=$?
fi
if [ -n "$diagnostic" ]; then
  ${args.literal ? "" : 'case "$status" in 1|2) exit 4 ;; esac'}
  printf '%s\\n' 'Could not check the search pattern.' >&2
  exit 3
fi
[ "$status" -le 1 ] || exit 3
${traverse(`-type f${include} -exec sh -c ${shellQuote(grepFiles)} sh '{}' +`)}`;
}
