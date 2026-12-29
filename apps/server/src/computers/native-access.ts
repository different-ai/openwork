import { createHash, randomUUID } from "node:crypto";
import type { NativeAccess, NativeApproval } from "@openwork/types/computer-picker";
import { nativeChatApprovalId, type NativeRunInput } from "./native-chat.js";

type Rule = { mode: NativeApproval; expires: number; revision: string; repeated: Set<string> };
const rules = new Map<string, Rule>();
const digest = (values: string[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");

function isBasicCheck(platform: string | undefined, input: NativeRunInput) {
  if (input.workdir !== undefined) return false;
  if (platform === "win32") return ["ver", "cd", "dir", "dir /b"].includes(input.command.toLowerCase());
  return (platform === "darwin" || platform === "linux") && ["pwd", "pwd -P", "pwd -L"].includes(input.command);
}

export function nativeAccess(directory: string, rootId: string, id: string, grant: string) {
  const key = digest([directory, rootId, id, grant]);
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
    if (rule && rule.expires > Date.now()) return rule;
    return reset("ask", Infinity);
  };
  const describe = () => {
    const rule = current();
    return {
      accessMode: rule.mode,
      accessVersion: digest([key, rule.revision]),
      ...(Number.isFinite(rule.expires) ? { accessExpires: rule.expires } : {}),
    };
  };
  return {
    describe,
    set({ mode, duration, version }: NativeAccess) {
      if (describe().accessVersion !== version) return false;
      reset(mode, mode === "ask" || duration === "chat" ? Infinity : Date.now() + (duration === "hour" ? 60 : 15) * 60_000);
      return true;
    },
    auto(platform: string | undefined, input: NativeRunInput) {
      const rule = current();
      if (rule.mode === "ask") return undefined;
      if (rule.mode === "full" || isBasicCheck(platform, input)
        || (rule.mode === "auto" && rule.repeated.has(nativeChatApprovalId(key, input)))) return rule.revision;
      return undefined;
    },
    remember(input: NativeRunInput, version: string) {
      const rule = current();
      if (rule.mode === "auto" && describe().accessVersion === version && rule.repeated.size < 128) {
        rule.repeated.add(nativeChatApprovalId(key, input));
      }
    },
  };
}
