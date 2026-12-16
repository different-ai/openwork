/** Single-quote a value for POSIX sh. Commands sent to a sandbox run through a shell. */
export function shellQuote(value: string) {
  return `'${value.replace(/'/g, `'"'"'`)}'`
}

export const backgroundHelp = "For long renders and builds, set background: true instead of splitting the work. timeoutMs then limits launch only. Check the log and exit file with shell on the same Computer before reporting completion. Guest jobs do not survive a restart. A 'Killed' message can mean low memory; check /proc/vmstat for oom_kill before assuming a timeout."

/** Keep the job and its bookkeeping inside the selected guest, outside shared folders. */
export function backgroundShellCommand(command: string) {
  const supervisor = `sh -c "$1"
code=$?
printf '%s\\n' "$code" > "$2/exit.tmp" && mv "$2/exit.tmp" "$2/exit"`
  return `command -v nohup >/dev/null && command -v setsid >/dev/null || exit 127
job=$(mktemp -d /tmp/openwork-job.XXXXXXXXXX) || exit 1
nohup setsid sh -c ${shellQuote(supervisor)} sh ${shellQuote(command)} "$job" </dev/null >"$job/log" 2>&1 &
printf 'Background job submitted. Process group: %s. Log: %s/log. Exit code when finished: %s/exit.\\n' "$!" "$job" "$job"`
}
