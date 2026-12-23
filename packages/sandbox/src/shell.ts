/** Single-quote a value for POSIX sh. Commands sent to a sandbox run through a shell. */
export function shellQuote(value: string) {
  return `'${value.replace(/'/g, `'"'"'`)}'`
}

export const backgroundHelp = "For long renders and builds, set background: true instead of splitting the work. timeoutMs then limits launch only. Check the log and exit file with shell on the same Computer before reporting completion. To cancel, verify the supervisor still owns the job before stopping its process group. Guest jobs do not survive a restart. A 'Killed' message can mean low memory; check /proc/vmstat for oom_kill before assuming a timeout."

const launch = "command -v nohup >/dev/null && command -v setsid >/dev/null || exit 127\n"

/** Keep the job and its bookkeeping inside the selected guest, outside shared folders. */
export function backgroundShellCommand(command: string) {
  const supervisor = `echo "$$" > "$2/pid.tmp" && mv "$2/pid.tmp" "$2/pid" || exit 1
sh -c "$1"
code=$?
printf '%s\\n' "$code" > "$2/exit.tmp" && mv "$2/exit.tmp" "$2/exit"`
  return `${launch}job=$(mktemp -d /tmp/openwork-job.XXXXXXXXXX) || exit 1
nohup setsid sh -c ${shellQuote(supervisor)} sh ${shellQuote(command)} "$job" </dev/null >"$job/log" 2>&1 &
for i in 1 2 3 4 5; do test -s "$job/pid" && break; sleep 0.1; done
if ! test -s "$job/pid"; then echo "Launch unconfirmed. Check $job/log and $job/exit before retrying." >&2; exit 1; fi
printf 'Background job submitted. Process group: %s. Log: %s/log. Exit code when finished: %s/exit.\\n' "$(cat "$job/pid")" "$job" "$job"`
}

export function backgroundProbe(command: string, stdout: string) {
  if (!command.startsWith(launch)) return
  const receipt = /^Background job submitted\. Process group: ([1-9]\d{0,9})\. Log: (\/tmp\/openwork-job\.[A-Za-z0-9]{6,16})\/log\. Exit code when finished: \2\/exit\.\n?$/.exec(stdout)
  if (!receipt) return
  const [, pid, job] = receipt
  return `test ! -e ${job}/exit && tr '\\000' '\\n' < /proc/${pid}/cmdline | grep -Fxq ${job}`
}
