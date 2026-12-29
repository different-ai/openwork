import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openworkConfigDir } from "@openwork/paths";
import { nativeApprovalSchema } from "@openwork/types/computer-picker";
import type { NativeAccess, NativeApproval } from "@openwork/types/computer-picker";
import { nativeDecision } from "./native-policy.js";
import type { NativeRunInput } from "./native-chat.js";

type Rule = { staged?: { nonce: string; until: number; access: NativeAccess }; persistent?: boolean; mode: NativeApproval; expires: number; revision: string };
const rules = new Map<string, Rule>();
const digest = (values: string[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");

export function nativeAccess(directory: string, rootId: string, id: string, grant: string, storage = openworkConfigDir()) {
  const key = digest([storage, directory, rootId, id, grant]);
  const folder = join(storage, "native-approvals");
  const path = join(folder, key);
  const reset = (mode: NativeApproval, expires: number) => {
    const rule: Rule = { mode, expires, revision: randomUUID() };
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
        if (saved.mode === "reads") return reset("ask", Infinity);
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
  const describe = () => {
    const rule = current();
    return {
      accessMode: rule.mode,
      ...(rule.persistent && { accessPersistent: true }),
      accessVersion: digest([key, rule.revision]),
      ...(Number.isFinite(rule.expires) ? { accessExpires: rule.expires } : {}),
    };
  };
  return {
    describe,
    activate(nonce: string, version?: string) {
      const rule = current();
      const staged = rule.staged;
      if (!staged || staged.nonce !== nonce || staged.access.version !== version) return;
      delete rule.staged;
      if (staged.until > Date.now()) this.set(staged.access);
    },
    set({ mode, duration, version, afterApproval }: NativeAccess) {
      const state = describe();
      if (state.accessVersion !== version) return false;
      if (afterApproval) {
        if (mode !== "auto" || duration !== "chat" || state.accessMode !== "ask") return false;
        current().staged = { nonce: afterApproval, until: Date.now() + 60_000, access: { mode, duration, version } };
        return true;
      }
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
    auto(platform: string | undefined, input: NativeRunInput, extendedJob = false) {
      const rule = current();
      return nativeDecision(rule.mode, platform, input, extendedJob) === "allow" ? rule.revision : undefined;
    },
  };
}
