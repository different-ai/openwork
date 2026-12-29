import { decideAgentPermission, type AgentPermissionRule } from "@openwork/types/den/agent-permissions-runtime";
import type { NativeApproval } from "@openwork/types/computer-picker";
import type { NativeRunInput } from "./native-chat.js";
import { scan, type Result } from "./opencode/scan.js";

type Command = Extract<Result, { kind: "scanned" }>["commands"][number];

function inspectionRules(patterns: string[]): AgentPermissionRule[] {
  const source = "Native Auto";
  return [
    { action: "shell", resource: "*", effect: "ask", source },
    ...patterns.map((resource): AgentPermissionRule => ({ action: "shell", resource, effect: "allow", source })),
  ];
}

const posix = inspectionRules([
  ...["echo *", "hostname", "pwd", "pwd -P", "pwd -L", "date", "date +*", "ls", "ls -*"]
    .flatMap(pattern => [pattern, `/bin/${pattern}`]),
  ...["id", "whoami", "uname", "uname -*"].flatMap(pattern => [pattern, `/usr/bin/${pattern}`]),
]);
const windows = inspectionRules(["ver", "cd", "chdir", "dir", "dir /a", "dir /b", "dir /w"]);

const operands = new Map([
  ["date", /^\+[%a-zA-Z0-9 :._/+-]*$/], ["ls", /^-[alh]+$/], ["uname", /^-[amsr]+$/],
]);
function inspectionResource({ words, rawWords }: Command) {
  const [head, ...args] = words;
  if (!head || head !== rawWords[0]) return;
  const operand = operands.get(head.slice(head.lastIndexOf("/") + 1));
  if (operand && args.length && (args.length !== 1 || !operand.test(args[0] ?? ""))) return;
  return words.join(" ");
}

function commands(platform: string | undefined, command: string): Command[] {
  if (platform !== "darwin" && platform !== "linux") return [];
  try {
    const result = scan(command, "posix");
    if (result.kind === "scanned") return result.commands;
  } catch { return []; }
  return [];
}

export function nativeShellResources(platform: string | undefined, command: string) {
  return [...new Set([command, ...commands(platform, command).map(item => item.resource)])];
}

export function nativeDecision(mode: NativeApproval, platform: string | undefined, input: NativeRunInput, extendedJob = false) {
  if (mode === "full") return "allow";
  if (mode !== "auto" || extendedJob || input.workdir !== undefined || input.session || input.fileTask) return "ask";
  const { command } = input;
  if (platform === "win32") {
    if (/[^a-zA-Z /]/.test(command)) return "ask";
    return decideAgentPermission(windows, "shell", [command.toLowerCase()]).effect;
  }

  if (/[^a-zA-Z0-9 _.,:/'"%+()$-]|\$(?!\()|\$\(\(/.test(command)) return "ask";
  const parts = commands(platform, command);
  if (parts.length !== 1 + (command.match(/\$\(/g)?.length ?? 0)
    || parts[0]?.resource !== command.trim()) return "ask";
  const resources: string[] = [];
  for (const part of parts) {
    const resource = inspectionResource(part);
    if (!resource) return "ask";
    resources.push(resource);
  }
  return decideAgentPermission(posix, "shell", resources).effect;
}
