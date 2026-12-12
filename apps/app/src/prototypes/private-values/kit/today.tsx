import type { ComputerRequest, PrivateValueFill } from "@openwork/types/desktop-ipc";

import { ComputerRequestPanel } from "@/react-app/domains/session/computer/computer-request-panel";

import { PLACES, SECRETS } from "../model";
import { Stage } from "./case-layout";
import type { TodayCardProps, TodayRequestName } from "./contracts";

function credentialRequest(
  name: TodayRequestName,
  credential: NonNullable<ComputerRequest["credential"]>,
  standing?: false,
): ComputerRequest {
  return {
    id: `prototype-${name}`,
    reason: "credential",
    computer: "This Mac",
    placement: "local",
    credential,
    ...(standing === false ? { standing } : {}),
  };
}

const freestyleFill = { field: `$${SECRETS.freestyle.name}`, command: SECRETS.freestyle.source.command } satisfies PrivateValueFill;
const geminiFill = { field: `$${SECRETS.gemini.name}`, ask: SECRETS.gemini.name } satisfies PrivateValueFill;
const payrollFill = { field: PLACES.payrollPage.field, command: SECRETS.payroll.source.command } satisfies PrivateValueFill;
const payrollSite = new URL(PLACES.payrollPage.url).origin;
const sealUrl = `https://${SECRETS.accessToken.source.from}/oauth/token`;

function freestyleRun(name: TodayRequestName, command: string[]) {
  return credentialRequest(name, { use: { kind: "run", command }, fills: [freestyleFill], remember: true, everywhere: true });
}

export const TODAY: Record<TodayRequestName, ComputerRequest> = {
  firstRun: freestyleRun("firstRun", PLACES.summarize.command),
  secondRun: freestyleRun("secondRun", PLACES.listVms.command),
  thirdRun: freestyleRun("thirdRun", PLACES.stopIdle.command),
  requestSite: credentialRequest("requestSite", {
    use: { ...PLACES.freestyleApi, origin: new URL(PLACES.freestyleApi.url).origin },
    fills: [{ field: "header Authorization", command: SECRETS.freestyle.source.command }],
  }),
  fillPage: credentialRequest("fillPage", { site: payrollSite, fills: [payrollFill] }),
  paste: credentialRequest("paste", { use: { kind: "run", command: PLACES.deploy.command }, fills: [geminiFill] }),
  manyValues: credentialRequest("manyValues", {
    use: { kind: "run", command: PLACES.deploy.command },
    fills: [
      freestyleFill,
      { field: `$${SECRETS.daytona.name}`, command: SECRETS.daytona.source.command },
      { field: `$${SECRETS.github.name}`, command: SECRETS.github.source.command },
      geminiFill,
    ],
  }),
  unlock: credentialRequest("unlock", {
    site: payrollSite,
    fills: [
      { ...payrollFill, needs: "BW_SESSION" },
      { unlock: "BW_SESSION", program: "bw", ask: "Bitwarden session key" },
    ],
  }),
  seal: credentialRequest("seal", {
    use: {
      kind: "request", method: "POST", url: sealUrl, origin: new URL(sealUrl).origin,
      seal: [{ name: SECRETS.accessToken.name, from: "access_token", for: "https://api.example.com" }],
    },
    fills: [{ field: "body", command: SECRETS.github.source.command }],
  }, false),
  hidden: freestyleRun("hidden", PLACES.summarize.command.map((arg) => arg.replace(".py", "\u200B\u200B.py"))),
  orgAsk: credentialRequest("orgAsk", {
    use: { ...PLACES.stripeApi, origin: new URL(PLACES.stripeApi.url).origin },
    fills: [{ field: "header Authorization", command: SECRETS.stripeLive.source.command }],
  }, false),
};

export function TodayCard({ request }: TodayCardProps) {
  return (
    <div className="w-full overflow-hidden rounded-[18px] border border-dls-border bg-dls-surface [&>div]:border-b-0">
      <ComputerRequestPanel sessionId="prototype" request={request} />
    </div>
  );
}

const HINTS: Record<TodayRequestName, string> = {
  firstRun: "Use the Freestyle key to summarize VMs.",
  secondRun: "The same key prompts again for the list command.",
  thirdRun: "The same key prompts again for the stop command.",
  requestSite: "Put the Freestyle key in the Authorization header.",
  fillPage: "Fill the password field on the payroll site.",
  paste: "Paste the Gemini key and choose whether to keep it for this chat.",
  manyValues: "Send three values from commands and one pasted value to a deploy script.",
  unlock: "Paste a session key to unlock Bitwarden.",
  seal: "Keep the returned token for this chat without showing it to the agent.",
  hidden: "See the two hidden characters in the command.",
  orgAsk: "The organization requires approval every time.",
};

const TODAY_NAMES: TodayRequestName[] = [
  "firstRun", "secondRun", "thirdRun", "requestSite", "fillPage", "paste",
  "manyValues", "unlock", "seal", "hidden", "orgAsk",
];

export function Preview() {
  return (
    <div className="flex flex-col gap-6">
      {TODAY_NAMES.map((name) => (
        <Stage key={name} label={name} hint={HINTS[name]} className="w-full max-w-[760px]">
          <TodayCard request={TODAY[name]} />
        </Stage>
      ))}
    </div>
  );
}
