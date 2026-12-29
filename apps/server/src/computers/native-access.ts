import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openworkConfigDir } from "@openwork/paths";
import { nativeApprovalSchema } from "@openwork/types/computer-picker";
import type { NativeAccess, NativeApproval, NativeDecision } from "@openwork/types/computer-picker";
import { nativeChatApprovalId, type NativeRunInput } from "./native-chat.js";

type Rule = { persistent?: boolean; taskId?: string; mode: NativeApproval; expires: number; revision: string; repeated: Set<string> };
const rules = new Map<string, Rule>();
export function endNativeTask(taskId: string) {
  for (const [key, rule] of rules) if (rule.taskId === taskId) rules.delete(key);
}
const digest = (values: string[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");

function isBasicCheck(platform: string | undefined, input: NativeRunInput) {
  if (input.workdir !== undefined) return false;
  if (platform === "win32") return ["ver", "cd", "dir", "dir /b"].includes(input.command.toLowerCase());
  return (platform === "darwin" || platform === "linux") && ["pwd", "pwd -P", "pwd -L"].includes(input.command);
}

function lowRisk(platform: string | undefined, input: NativeRunInput) {
  if (input.workdir || input.session || input.fileTask) return false;
  if (platform === "win32") return ["chdir", "dir /a", "dir /w"].includes(input.command.toLowerCase());
  return (platform === "linux" || platform === "darwin")
    && /^(?:\/bin\/(?:pwd|ls(?: -[alh]+)?|date|hostname)|\/usr\/bin\/(?:id|whoami|uname(?: -[amsr]+)?))$/.test(input.command);
}

export function nativeAccess(directory: string, rootId: string, id: string, grant: string, storage = openworkConfigDir()) {
  const key = digest([storage, directory, rootId, id, grant]);
  const folder = join(storage, "native-approvals");
  const path = join(folder, key);
  const reset = (mode: NativeApproval, expires: number) => {
    const rule: Rule = { mode, expires, revision: randomUUID(), repeated: new Set() };
    rules.set(key, rule);
    if (rules.size > 512) {
      const oldest = rules.keys().next();
      if (!oldest.done) rules.delete(oldest.value);
    }
    return rule;
  };
  const current = () => {
    const rule = rules.get(key);
    if (rule && !rule.persistent && rule.expires > Date.now()) return rule;
    if (!rule || rule.persistent) {
      try {
        const saved = JSON.parse(readFileSync(path, "utf8"));
        const mode = nativeApprovalSchema.parse(saved.mode);
        if (saved.key === key && typeof saved.revision === "string") {
          if (rule && rule.revision === saved.revision && rule.mode === mode) return rule;
          const restored = { ...reset(mode, Infinity), revision: saved.revision, persistent: true };
          rules.set(key, restored);
          return restored;
        }
      } catch { return reset("ask", Infinity); }
    }
    return reset("ask", Infinity);
  };
  const effective = (rule: Rule, taskId?: string) => rule.taskId && rule.taskId !== taskId ? "ask" : rule.mode;
  const describe = (taskId?: string) => {
    const rule = current();
    return {
      accessMode: effective(rule, taskId),
      ...(rule.taskId && { taskMode: rule.mode }),
      ...(rule.persistent && { accessPersistent: true }),
      accessVersion: digest([key, rule.revision]),
      ...(Number.isFinite(rule.expires) ? { accessExpires: rule.expires } : {}),
    };
  };
  return {
    describe,
    applyDecision({ mode, duration, prompt }: NativeDecision, taskId?: string) {
      const state = describe(taskId);
      if (state.accessMode !== "ask" || prompt.computerId !== id || state.accessVersion !== prompt.version) return false;
      if (duration !== "task") return this.set({ mode, duration, version: prompt.version });
      if (!taskId || !prompt.task) return false;
      reset(mode, Infinity).taskId = taskId;
      return true;
    },
    set({ mode, duration, version }: NativeAccess) {
      if (describe().accessVersion !== version) return false;
      if (duration === "persistent" && mode !== "ask") {
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        const revision = randomUUID();
        const temp = join(folder, revision);
        writeFileSync(temp, JSON.stringify({ mode, revision, key }), { mode: 0o600, flag: "wx" });
        renameSync(temp, path);
        rules.delete(key);
        return true;
      }
      if (current().persistent) rmSync(path, { force: true });
      reset(mode, mode === "ask" || duration === "chat" ? Infinity : Date.now() + (duration === "hour" ? 60 : 15) * 60_000);
      return true;
    },
    auto(platform: string | undefined, input: NativeRunInput, taskId?: string) {
      const rule = current();
      if (effective(rule, taskId) === "ask") return undefined;
      if (rule.mode === "full" || isBasicCheck(platform, input)
        || (rule.mode === "auto" && (lowRisk(platform, input) || rule.repeated.has(nativeChatApprovalId(key, input))))) return rule.revision;
      return undefined;
    },
    remember(input: NativeRunInput, version: string, taskId?: string) {
      const rule = current();
      if (effective(rule, taskId) === "auto" && describe().accessVersion === version) {
        rule.repeated.add(nativeChatApprovalId(key, input));
      }
    },
  };
}
