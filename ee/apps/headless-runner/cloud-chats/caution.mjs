const cautions = [
  ["delete files in bulk", /(?:^|[\s;&|(`])(?:rm\s+(?:(?:-[a-zA-Z]+|--[a-z-]+)\s+)*(?:-[a-zA-Z]*[rR][a-zA-Z]*\b|--recursive\b)|rm\b[^|;&]*[*?]|shred\b|find\b[^|;&]*\s-delete\b|xargs\s+(?:-\S+\s+)*rm\b|git\s+clean\b)/],
  ["discard uncommitted work", /(?:^|[\s;&|(`])git\s+(?:reset\s+--hard|checkout\s+(?:--\s+)?\.|restore\s+(?:--\S+\s+)*\.)/],
  ["publish or push your work", /(?:^|[\s;&|(`])(?:git\s+push\b|(?:npm|pnpm|yarn|bun|cargo|twine|gem)\s+(?:publish|upload|push)\b|gh\s+(?:release|pr\s+merge|repo\s+delete)\b)/],
  ["run with administrator rights", /(?:^|[\s;&|(`])(?:sudo|doas|su)\b/],
  ["send data to another machine", /(?:^|[\s;&|(`])(?:ssh|scp|sftp|rsync|nc|ncat|netcat|telnet|ftp)\b|(?:^|[\s;&|(`])(?:curl|wget)\b[^|;&]*(?:\s-[a-zA-Z]*[dFT]\b|\s--(?:data|form|upload-file|post-data|post-file|json)\b|\s-X\s*(?:POST|PUT|PATCH|DELETE)\b)/],
  ["run a downloaded script", /(?:^|[\s;&|(`])(?:curl|wget)\b[^;&]*\|\s*(?:sudo\s+)?(?:ba|z|k|da)?sh\b/],
  ["change permissions or ownership broadly", /(?:^|[\s;&|(`])(?:chmod|chown|chgrp)\s+(?:-[a-zA-Z]*R|--recursive)\b/],
  ["stop other programs or the machine", /(?:^|[\s;&|(`])(?:killall|pkill|shutdown|reboot|halt|kill\s+-(?:9|KILL)\b)/],
  ["write to a disk or device", /(?:^|[\s;&|(`])(?:dd\s+[^|;&]*\bof=|mkfs\b|diskutil\b|fdisk\b)|>\s*\/dev\/(?!null\b|stdout\b|stderr\b)/],
]

export function commandCaution(command) {
  if (typeof command !== "string") return "run a command that could not be read"
  for (const [reason, pattern] of cautions) if (pattern.test(command)) return reason
  return null
}

export function callCaution(call) {
  return call?.tool === "shell" ? commandCaution(call.input?.command) : null
}
