import { Lock } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";

import { defineCase } from "../case";
import { Notes, PolicyTabs, Stage } from "../kit/case-layout";
import { AgentTurn, ChatFrame, Step, UserTurn } from "../kit/chat-frame";
import { ChatSecretsPill } from "../kit/chat-secrets-pill";
import type { ChatSecretsPillProps, UseReceiptProps } from "../kit/contracts";
import { SecretUseCard } from "../kit/secret-use-card";
import { UseReceipt } from "../kit/use-receipt";
import {
  CHAT, FIRST_USE, MEMBERS, PLACES, POLICIES, SECRETS, grantFor, placeName, resolve,
  type Grant, type OfferScope, type Outcome, type PolicyName, type Use,
} from "../model";

const DAYTONA_USE: Use = { secrets: [SECRETS.daytona], place: PLACES.listVms };
const GITHUB_USE: Use = {
  secrets: [SECRETS.github],
  place: { ...PLACES.listVms, command: PLACES.listVms.command.map((part) => part.replace(/list_vms\.py$/, "find_repo.py")) },
};
const NEW_SITE_USE: Use = { secrets: [SECRETS.freestyle], place: PLACES.unknownApi };
const USES = [FIRST_USE, DAYTONA_USE, GITHUB_USE];
const WILDCARD: Grant = { id: "hands-off-programs", secretId: "*", place: "programs", scope: "chat", chatId: CHAT.id };
const YOU = { layer: "member", name: "You" } as const;

type Session = {
  handsOff: boolean;
  exceptions: string[];
  stoppedName?: string;
  chatGrants: Grant[];
  workspaceGrants: Grant[];
  receipts: UseReceiptProps[];
  next: Use;
  pending?: { use: Use; outcome: Outcome; notice?: { tone: "neutral" | "warning"; text: string } };
  dirty: boolean;
};

function initialSession(policyName: PolicyName): Session {
  const policy = POLICIES[policyName];
  const member = policyName === "trusting" ? MEMBERS.omar : MEMBERS.maya;
  const chatGrants = [FIRST_USE, DAYTONA_USE].flatMap((use) => {
    const outcome = resolve({ policy, member, chat: CHAT, use });
    return outcome.offers.some(({ scope, available }) => scope === "chat" && available)
      ? grantFor(use, "chat", CHAT) : [];
  });
  const chat = { ...CHAT, grants: chatGrants };
  const receipts: UseReceiptProps[] = [FIRST_USE, DAYTONA_USE].flatMap((use) => {
    const outcome = resolve({ policy, member, chat, use });
    return outcome.result === "auto" ? [{ use, state: "used", by: outcome.by, time: "1s" }] : [];
  });
  const github = resolve({ policy, member, chat, use: GITHUB_USE });
  if (github.result === "blocked") receipts.push({ use: GITHUB_USE, state: "blocked", by: github.by });
  return { handsOff: false, exceptions: [], chatGrants, workspaceGrants: [], receipts, next: GITHUB_USE, dirty: false };
}

function HandsOffScene({ policyName, onDirty }: { policyName: PolicyName; onDirty: () => void }) {
  const [session, setSession] = useState(() => initialSession(policyName));
  const policy = POLICIES[policyName];
  const member = policyName === "trusting" ? MEMBERS.omar : MEMBERS.maya;
  const base = resolve({ policy, member, chat: CHAT, use: GITHUB_USE });
  const canGoHandsOff = base.ceiling !== "once";
  const admin = base.by.name.replace(/^Everyone at /, "");
  const lock = canGoHandsOff ? undefined : {
    by: base.by,
    reason: base.result === "blocked"
      ? `${base.summary} Ask an admin at ${admin}.`
      : `${base.summary} Ask a ${admin} admin to change this.`,
  };

  function decide(use: Use) {
    const viewer = { ...member, grants: [...member.grants, ...session.workspaceGrants] };
    const chat = { ...CHAT, grants: session.chatGrants };
    const outcome = resolve({ policy, member: viewer, chat, use });
    if (!canGoHandsOff || !session.handsOff || use.place.kind !== "program" || outcome.ceiling === "once"
      || use.secrets.some(({ id, note }) => session.exceptions.includes(id) || note === "production")) return outcome;
    return resolve({ policy, member: viewer, chat: { ...chat, grants: [...chat.grants, WILDCARD] }, use });
  }

  const items: ChatSecretsPillProps["items"] = USES.flatMap((use) => {
    const outcome = decide(use);
    const [secret] = use.secrets;
    const uses = session.receipts.filter((receipt) => (receipt.state === "used" || receipt.state === "approved")
      && receipt.use.secrets.some(({ id }) => id === secret.id)).length;
    if (outcome.result !== "auto" || !uses) return [];
    const scope = outcome.by.layer === "member" ? "workspace" : "chat";
    return [{ secret, scope, by: outcome.by, uses, where: scope === "workspace" ? "Any command in this workspace" : "Any command in this chat" }];
  });

  function runUse(use: Use) {
    if (session.pending || base.result === "blocked") return;
    onDirty();
    const outcome = decide(use);
    if (outcome.result === "ask") {
      const notice = use === NEW_SITE_USE && session.handsOff
        ? { tone: "warning" as const, text: "New sites still ask even when ‘Don’t ask in this chat’ is on." }
        : session.exceptions.includes(use.secrets[0].id)
          ? { tone: "neutral" as const, text: `You stopped allowing ${use.secrets[0].name}, so this step asks again.` }
          : undefined;
      setSession((current) => ({ ...current, dirty: true, pending: { use, outcome, notice } }));
    } else {
      setSession((current) => ({
        ...current,
        dirty: true,
        stoppedName: undefined,
        receipts: [...current.receipts, { use, by: outcome.by, state: outcome.result === "auto" ? "used" : "blocked", time: outcome.result === "auto" ? "1s" : undefined }],
      }));
    }
  }

  function answer(choice: OfferScope | "deny") {
    const pending = session.pending;
    if (!pending || (choice !== "deny" && !pending.outcome.offers.some(({ scope, available }) => scope === choice && available))) return;
    const { use } = pending;
    const grants = choice === "deny" ? [] : grantFor(use, choice, CHAT);
    const allowedIds = choice === "chat" || choice === "workspace" ? use.secrets.map(({ id }) => id) : [];
    setSession((current) => ({
      ...current,
      dirty: true,
      pending: undefined,
      stoppedName: undefined,
      exceptions: allowedIds.length ? current.exceptions.filter((id) => !allowedIds.includes(id)) : current.exceptions,
      chatGrants: choice === "chat" ? [...current.chatGrants, ...grants] : current.chatGrants,
      workspaceGrants: choice === "workspace" ? [...current.workspaceGrants, ...grants] : current.workspaceGrants,
      receipts: [...current.receipts, choice === "deny"
        ? { use, state: "declined", by: YOU }
        : { use, state: "approved", by: YOU, scope: choice, time: "1s" }],
    }));
  }

  function stop(secretId: string) {
    const next = USES.find((use) => use.secrets[0].id === secretId);
    if (!next) return;
    onDirty();
    setSession((current) => ({
      ...current,
      dirty: true,
      next,
      stoppedName: next.secrets[0].name,
      exceptions: current.exceptions.includes(secretId) ? current.exceptions : [...current.exceptions, secretId],
      chatGrants: current.chatGrants.filter((grant) => grant.secretId !== secretId),
      workspaceGrants: current.workspaceGrants.filter((grant) => grant.secretId !== secretId),
    }));
  }

  const pending = session.pending;
  const githubRan = session.receipts.some((receipt) => receipt.use.secrets[0].id === SECRETS.github.id && (receipt.state === "used" || receipt.state === "approved"));
  const stageHint = policyName === "trusting"
    ? "Finance"
    : policyName === "locked"
      ? "Blocked by Everyone at Acme"
      : session.handsOff
        ? "Hands-off on"
        : "Engineering";

  const statusLine = lock ? (
    <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <Lock aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={1.5} />
      <span>{lock.reason}</span>
    </span>
  ) : session.stoppedName ? (
    <span className="text-xs text-muted-foreground">
      Stopped <code className="font-mono">{session.stoppedName}</code> — next run will ask again.
    </span>
  ) : session.handsOff ? (
    <span className="text-xs text-muted-foreground">
      Hands-off on — trusted commands run without asking; new sites still ask.
    </span>
  ) : (
    <span className="text-xs text-muted-foreground">
      Next step uses <code className="font-mono">{session.next.secrets[0].name}</code>.
    </span>
  );

  return (
    <Stage label={policyName === "trusting" ? "Omar’s chat" : "Maya’s chat"} hint={stageHint} className="w-full">
      <ChatFrame
        height={520}
        dock={pending ? <SecretUseCard use={pending.use} outcome={pending.outcome} notice={pending.notice} onAnswer={answer} /> : undefined}
        pills={
          <ChatSecretsPill
            items={items}
            handsOff={canGoHandsOff && session.handsOff}
            handsOffLocked={lock}
            onHandsOffChange={(handsOff) => {
              if (!canGoHandsOff) return;
              onDirty();
              setSession((current) => ({ ...current, dirty: true, handsOff }));
            }}
            onStop={stop}
          />
        }
      >
        <UserTurn>Check which VMs are running and find their GitHub repository.</UserTurn>
        <AgentTurn>I’ll check the VM inventory, then look for the repository.</AgentTurn>
        <Step icon="file" label="Prepared the VM inventory check" />
        <div className="flex flex-col gap-0.5" aria-live="polite">
          {session.receipts.map((receipt, index) => {
            const secretId = receipt.use.secrets[0].id;
            const automatic = receipt.state === "used" && decide(receipt.use).result === "auto";
            const latestForSecret = !session.receipts.slice(index + 1).some(({ use }) => use.secrets[0].id === secretId);
            const action = automatic && latestForSecret && secretId === SECRETS.github.id
              ? { label: "Ask me next time", onClick: () => stop(secretId) }
              : undefined;
            return (
              <div key={index} className={action ? "[&_[data-state=used]_button]:opacity-100" : undefined}>
                <UseReceipt {...receipt} action={action} />
              </div>
            );
          })}
        </div>
      </ChatFrame>
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        {statusLine}
        {base.result !== "blocked" ? (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {canGoHandsOff && session.handsOff && githubRan ? (
              <Button type="button" size="xs" variant="outline" disabled={Boolean(pending)} onClick={() => runUse(NEW_SITE_USE)}>
                Send to new site (vm-metrics.io)
              </Button>
            ) : null}
            <Button type="button" size="xs" variant="outline" disabled={Boolean(pending)} onClick={() => runUse(session.next)}>
              Run {placeName(session.next.place)}
            </Button>
          </div>
        ) : null}
      </div>
    </Stage>
  );
}

function HandsOffCase() {
  const [policyName, setPolicyName] = useState<PolicyName>("open");
  const [replay, setReplay] = useState(0);
  const [dirty, setDirty] = useState(false);

  function reset() {
    setDirty(false);
    setReplay((value) => value + 1);
  }

  return (
    <div className="flex w-full max-w-[760px] flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <PolicyTabs value={policyName} onChange={(name) => { setPolicyName(name); setDirty(false); setReplay((value) => value + 1); }} />
        <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" disabled={!dirty} onClick={reset}>Reset</Button>
      </div>
      <HandsOffScene key={`${policyName}:${replay}`} policyName={policyName} onDirty={() => setDirty(true)} />
      <Notes items={[
        "The composer pill lists every key this chat can use, who allowed it, how often it ran, and a Stop button for each key.",
        "Turning on ‘Don’t ask in this chat’ lets trusted commands run without asking until the chat ends; new sites still ask.",
        "Stopping one key restores asking for that key immediately, and organization rules (like Finance asking every time) always hold.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "chat-hands-off",
  group: "In chat",
  title: "Hands-off for this chat",
  summary: "Tell one chat to stop asking for trusted commands, within the limits your organization sets.",
  built: true,
  Component: HandsOffCase,
});
