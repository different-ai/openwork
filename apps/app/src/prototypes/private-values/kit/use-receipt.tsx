import { Clock, KeyRound, Lock } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { CHAT, FIRST_USE, MEMBERS, PLACES, POLICIES, SECRETS, grantFor, placeAction, placeName, resolve, secretNames } from "../model";
import { Stage } from "./case-layout";
import type { UseReceiptProps } from "./contracts";

const APPROVAL_COPY = {
  once: "Allowed once by you",
  chat: "Allowed by you for this chat",
  workspace: "Always allowed by you",
} as const;

function decisionText({ state, by, scope }: UseReceiptProps) {
  switch (state) {
    case "used":
      if (by.layer === "chat") return "Allowed by you for this chat";
      if (by.layer === "member") return "Always allowed by you";
      return `Allowed by ${by.name}`;
    case "approved": return APPROVAL_COPY[scope ?? "once"];
    case "blocked": return `Blocked by ${by.name}`;
    case "declined": return "Not allowed by you";
    case "waiting": return undefined;
  }
}

function ReceiptLine({ receipt, stopped }: { receipt: UseReceiptProps; stopped?: boolean }) {
  const { use, state, time, action } = receipt;
  const used = state === "used" || state === "approved";
  const waiting = state === "waiting";
  const blocked = state === "blocked";
  const names = secretNames(use.secrets);
  const subject = use.secrets.length > 2 ? names : use.secrets.map((secret, index) => (
    <span key={secret.id}>{index > 0 ? " and " : null}<span className="font-mono">{secret.name}</span></span>
  ));
  const place = placeName(use.place);
  const destination = placeAction(use.place);
  const notUsed = use.secrets.length === 1 ? " was not used" : " were not used";
  const sentence = used ? `Used ${names} to ${destination}` : waiting ? `Waiting for you to allow ${names}` : `${names}${notUsed}`;
  const decision = decisionText(receipt);
  const Icon = blocked ? Lock : waiting ? Clock : KeyRound;
  const pinAction = blocked || waiting || stopped;

  return (
    <div data-testid="prototype-use-receipt" data-state={state} className="group/receipt flex min-h-6.5 min-w-0 items-center gap-2 text-sm text-muted-foreground">
      <span className={cn("inline-flex size-4 shrink-0 items-center justify-center", (blocked || waiting) && "text-foreground/75")}>
        <Icon className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
      </span>
      <span className="flex min-w-0 flex-1 items-baseline gap-x-2 gap-y-0.5">
        <span className={cn("min-w-0 truncate", blocked && "text-foreground/85")} title={sentence}>
          {used ? <>Used {subject} to {destination.slice(0, destination.length - place.length)}<span className="font-mono">{place}</span></>
            : waiting ? <>Waiting for you to allow {subject}</>
              : <>{subject}{notUsed}</>}
        </span>
        {decision ? (
          <span className="max-w-[44%] shrink-0 truncate text-[11px] text-muted-foreground/85" title={decision}>
            {decision}
          </span>
        ) : null}
        {stopped !== undefined ? (
          <span role="status" className="shrink-0 whitespace-nowrap text-[11px] text-muted-foreground/85">
            {stopped ? "Stopped just now" : null}
          </span>
        ) : null}
      </span>
      {time ? <span className="shrink-0 whitespace-nowrap text-right text-[11px] tabular-nums text-muted-foreground/80">{time}</span> : null}
      {action ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={action.onClick}
          className={cn(
            "shrink-0 whitespace-nowrap text-muted-foreground hover:text-foreground",
            stopped !== undefined && "min-w-25 justify-end",
            !pinAction && "opacity-0 transition-opacity duration-150 ease-out group-hover/receipt:opacity-100 group-focus-within/receipt:opacity-100 pointer-coarse:opacity-100 motion-reduce:transition-none",
          )}
        >
          {action.label}
        </Button>
      ) : null}
    </div>
  );
}

export function UseReceipt(props: UseReceiptProps) {
  return <ReceiptLine receipt={props} />;
}

const SECOND_USE = { ...FIRST_USE, place: PLACES.listVms };
const LONG_USE = {
  ...FIRST_USE,
  place: {
    ...PLACES.stopIdle,
    command: PLACES.stopIdle.command.map((part) => part.replace("stop_idle_vms.py", "stop_idle_vms_after_exporting_workspace_usage_and_checking_owner_exceptions.py")),
  },
};
const PAGE_USE = { secrets: [SECRETS.payroll], place: PLACES.payrollPage };
const chatGrant = { ...CHAT, grants: grantFor(FIRST_USE, "chat", CHAT) };
const memberGrant = { ...MEMBERS.maya, grants: grantFor(FIRST_USE, "workspace", CHAT) };
const byChat = resolve({ policy: POLICIES.open, member: MEMBERS.maya, chat: chatGrant, use: SECOND_USE }).by;
const byMember = resolve({ policy: POLICIES.open, member: memberGrant, chat: CHAT, use: SECOND_USE }).by;
const byTeam = resolve({ policy: POLICIES.trusting, member: MEMBERS.maya, chat: CHAT, use: LONG_USE }).by;
const orgPagePolicy = {
  ...POLICIES.open,
  everyone: [{ id: "payroll-page", secret: SECRETS.payroll.name, place: "page:workforcenow.adp.com", dial: "pre_approved" as const }],
};
const byOrg = resolve({ policy: orgPagePolicy, member: MEMBERS.maya, chat: CHAT, use: PAGE_USE }).by;
const blocked = resolve({ policy: POLICIES.trusting, member: MEMBERS.sam, chat: CHAT, use: SECOND_USE });
const waitingUse = { ...SECOND_USE, unattended: true };
const waiting = resolve({ policy: POLICIES.open, member: MEMBERS.maya, chat: CHAT, use: waitingUse });
const you = { layer: "member", name: "You" } as const;

export function Preview() {
  const [stopped, setStopped] = useState(false);
  const [requested, setRequested] = useState(false);
  const [answered, setAnswered] = useState(false);

  return (
    <Stage label="Transcript receipts" className="w-full max-w-[720px]">
      <div className="flex flex-col gap-1">
        <UseReceipt use={SECOND_USE} state="used" by={byChat} time="2s" />
        <UseReceipt use={SECOND_USE} state="used" by={byMember} time="1s" />
        <UseReceipt use={LONG_USE} state="used" by={byTeam} time="3s" />
        <UseReceipt use={PAGE_USE} state="used" by={byOrg} time="1s" />
        <UseReceipt use={FIRST_USE} state="approved" by={you} scope="once" time="2s" />
        <UseReceipt use={FIRST_USE} state="approved" by={you} scope="chat" time="2s" />
        <UseReceipt use={FIRST_USE} state="approved" by={you} scope="workspace" time="2s" />
        <UseReceipt use={SECOND_USE} state="blocked" by={blocked.by} action={{ label: requested ? "Cancel request" : "Request access", onClick: () => setRequested(!requested) }} />
        <UseReceipt use={waitingUse} state={answered ? "approved" : "waiting"} by={answered ? you : waiting.by} scope={answered ? "once" : undefined} action={answered ? undefined : { label: "Allow once", onClick: () => setAnswered(true) }} />
        <UseReceipt use={FIRST_USE} state="declined" by={you} />
      </div>
      <div className="pt-3">
        <ReceiptLine
          stopped={stopped}
          receipt={{
            use: SECOND_USE,
            state: "used",
            by: byChat,
            time: "2s",
            action: { label: stopped ? "Undo" : "Stop allowing", onClick: () => setStopped(!stopped) },
          }}
        />
      </div>
    </Stage>
  );
}
