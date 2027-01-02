import { useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { defineCase } from "../case";
import { Metric, Notes, Stage } from "../kit/case-layout";
import {
  Group,
  LayoutSection,
  LayoutSectionItemDescription,
  LayoutSectionItemTitle,
  OrganizationSet,
  Row,
  RowText,
  SettingsFrame,
} from "../kit/settings-kit";
import { CHAT, FIRST_USE, MEMBERS, PLACES, POLICIES, SECRETS, line, resolve, type Place, type Secret, type Use } from "../model";

const SWITCHES = [
  { name: "commands", title: "Get values from commands", description: "OpenWork runs a command you approve, such as your password manager's, and puts what it prints where it is needed: a website field, a program or a request." },
  { name: "paste", title: "Paste values into the card", description: "The agent asks, you paste the value into OpenWork's own card, and it goes straight to where it is needed." },
  { name: "keep", title: "Keep a pasted value for the chat", description: "Offers to keep a value you paste until the chat ends or OpenWork quits, so you paste it once." },
] as const;
type SwitchName = (typeof SWITCHES)[number]["name"];
const ALL_ON = { commands: true, paste: true, keep: true };

function target(place: Place) {
  if (place.kind === "program") return `run ${line(place.command)}`;
  if (place.kind === "request") return `${place.method} ${place.url}`;
  return new URL(place.url).origin;
}

function field(secret: Secret, place: Place) {
  if (place.kind === "program") return `$${secret.name}`;
  if (place.kind === "request") return "header Authorization";
  return place.field;
}

const GRANTS = [
  { id: "payroll-always", scope: "always", secret: SECRETS.payroll, place: PLACES.payrollPage },
  { id: "freestyle-api-always", scope: "always", secret: SECRETS.freestyle, place: PLACES.freestyleApi },
  { id: "freestyle-run-chat", scope: "chat", secret: SECRETS.freestyle, place: FIRST_USE.place },
  { id: "gemini-deploy-chat", scope: "chat", secret: SECRETS.gemini, place: PLACES.deploy, keptId: SECRETS.gemini.id },
] as const;

const REMEMBERED = [
  { secret: SECRETS.freestyle, label: `${field(SECRETS.freestyle, PLACES.summarize)} · run ${PLACES.summarize.command[0]}` },
  { secret: SECRETS.payroll, label: `${PLACES.payrollPage.field} · ${target(PLACES.payrollPage)}` },
];

const KEPT = [
  { secret: SECRETS.gemini, destination: `run:${PLACES.deploy.command[0].split("/").at(-1)}` },
  { secret: SECRETS.accessToken, destination: `https://${SECRETS.accessToken.source.from}` },
];

const TERMINAL = [
  { program: SECRETS.freestyle.source.command[0], general: false },
  { program: SECRETS.payroll.source.command[0], general: false },
  { program: PLACES.summarize.command[0], general: true },
];

const RECENT: { use: Use; answer: "approved" | "declined"; approval?: string; at: string }[] = [
  { use: FIRST_USE, answer: "approved", approval: "Always for the chat", at: "2026-12-10T10:42:00" },
  { use: { secrets: [SECRETS.payroll], place: PLACES.payrollPage }, answer: "approved", approval: "Always, in every chat", at: "2026-12-10T10:36:00" },
  { use: { secrets: [SECRETS.stripeLive], place: PLACES.stripeApi }, answer: "declined", at: "2026-12-10T10:31:00" },
];

const MAPPING: ReadonlyArray<{ today: string; target: string; detail: string }> = [
  { today: SWITCHES[0].title, target: "Private values", detail: "Kept as a switch. Sources also appear under Secrets." },
  { today: SWITCHES[1].title, target: "Private values", detail: "Kept as a switch. Paste whenever asked." },
  { today: SWITCHES[2].title, target: "Ask dial", detail: "Folded into Allow for this chat — no separate switch." },
  { today: "Always used without asking, in every chat", target: "Secrets the agent can use", detail: "Workspace approvals live under each secret." },
  { today: "Always used without asking, in one chat", target: "Secrets the agent can use", detail: "Chat approvals live under each secret." },
  { today: "Remembered commands", target: "Secrets the agent can use", detail: "Each secret lists its source after its first use." },
  { today: "Kept for a chat", target: "Secrets the agent can use", detail: "Pasted values appear in the same secret list." },
  { today: "Kept out of the agent's terminal", target: "Removed from Settings", detail: "Still enforced automatically behind the scenes." },
  { today: "Recent fills", target: "Activity", detail: "Every use, who allowed or blocked it, and one-click revoke." },
];

function Mono({ children }: { children: ReactNode }) {
  return <span dir="ltr" className="min-w-0 wrap-anywhere font-mono">{children}</span>;
}

function DetailRow({ title, detail, children }: { title: ReactNode; detail: ReactNode; children?: ReactNode }) {
  return (
    <Row className="items-center">
      <RowText>
        <LayoutSectionItemTitle>{title}</LayoutSectionItemTitle>
        <LayoutSectionItemDescription className="wrap-anywhere text-xs">{detail}</LayoutSectionItemDescription>
      </RowText>
      {children}
    </Row>
  );
}

function RowAction({ action, label, onClick }: { action: "Remove" | "Forget"; label: string; onClick: () => void }) {
  return <Button type="button" size="sm" variant="outline" className="ml-auto shrink-0" aria-label={label} onClick={onClick}>{action}</Button>;
}

function count(total: number, singular: string, plural = `${singular}s`) {
  return `${total} ${total === 1 ? singular : plural}`;
}

function SettingsToday() {
  const [switches, setSwitches] = useState(ALL_ON);
  const [grants, setGrants] = useState<(typeof GRANTS)[number][]>([...GRANTS]);
  const [remembered, setRemembered] = useState(REMEMBERED);
  const [kept, setKept] = useState(KEPT);
  const [terminal, setTerminal] = useState(TERMINAL);

  function setSwitch(name: SwitchName, enabled: boolean) {
    setSwitches((current) => ({ ...current, [name]: enabled }));
    if (!enabled && name === "commands") setGrants([]);
    if (!enabled && name !== "commands") {
      setKept([]);
      setGrants((current) => current.filter((grant) => !("keptId" in grant)));
    }
  }

  function reset() {
    setSwitches(ALL_ON);
    setGrants([...GRANTS]);
    setRemembered(REMEMBERED);
    setKept(KEPT);
    setTerminal(TERMINAL);
  }

  const everywhere = grants.filter((grant) => grant.scope === "always");
  const inChat = grants.filter((grant) => grant.scope === "chat");
  const grantRow = ({ id, secret, place }: (typeof GRANTS)[number]) => {
    const site = target(place);
    const label = field(secret, place);
    const command = secret.source.kind === "command" ? line(secret.source.command) : undefined;
    return (
      <DetailRow key={id} title={<Mono>{site}</Mono>} detail={command === undefined
        ? <><Mono>{label}</Mono>, from the value you kept for this chat</>
        : <>The {label} field, from <Mono>{command}</Mono></>}>
        <RowAction action="Remove" label={`Ask again before using ${command ?? "the value you kept"} for ${site}`} onClick={() => setGrants((current) => current.filter((entry) => entry.id !== id))} />
      </DetailRow>
    );
  };

  return (
    <>
      <div className="grid min-w-0 items-start gap-6 min-[1280px]:grid-cols-[minmax(0,1fr)_24rem]">
        <Stage label="Today" hint={<Button type="button" size="xs" variant="ghost" onClick={reset}>Reset preview</Button>}>
          <SettingsFrame className="h-auto">
            <LayoutSection id="private-values">
              <Group title="Private values" footnote="Passwords, codes and other values the agent puts into a website, a program or a request without seeing them. You approve each use on a card in the chat: once, for that chat, or always.">
                {SWITCHES.map(({ name, title, description }) => (
                  <Row key={name} className="items-center">
                    <RowText>
                      <LayoutSectionItemTitle>{title}</LayoutSectionItemTitle>
                      <LayoutSectionItemDescription>{description}</LayoutSectionItemDescription>
                    </RowText>
                    <Switch
                      className="ml-auto shrink-0"
                      aria-label={title}
                      checked={switches[name] && (name !== "keep" || switches.paste)}
                      disabled={name === "keep" && !switches.paste}
                      onCheckedChange={(checked) => setSwitch(name, checked)}
                    />
                  </Row>
                ))}
              </Group>
              {everywhere.length ? (
                <Group title="Always used without asking, in every chat" count={count(everywhere.length, "choice")} footnote="Kept on this computer for your account until you remove it. Each covers exactly the command and the place shown, and nothing else. No value is kept.">
                  {everywhere.map(grantRow)}
                </Group>
              ) : null}
              {inChat.length ? (
                <Group title="Always used without asking, in one chat" count={count(inChat.length, "choice")} footnote="Each holds in the chat where you chose Always, until OpenWork quits.">
                  {inChat.map(grantRow)}
                </Group>
              ) : null}
              {remembered.length ? (
                <Group title="Remembered commands" count={count(remembered.length, "command")} footnote="Commands you asked OpenWork to remember as sources. The agent is told they exist so it can name one in a new chat. Remembering approves nothing: you are still asked before each use.">
                  {remembered.map(({ secret, label }) => {
                    const command = line(secret.source.command);
                    return (
                      <DetailRow key={secret.id} title={<Mono>{command}</Mono>} detail={<>First used for <Mono>{label}</Mono></>}>
                        <RowAction action="Forget" label={`Forget the command ${command}`} onClick={() => setRemembered((current) => current.filter((entry) => entry.secret.id !== secret.id))} />
                      </DetailRow>
                    );
                  })}
                </Group>
              ) : null}
              {kept.length ? (
                <Group title="Kept for a chat" count={count(kept.length, "value")} footnote="Kept in memory only, never on disk, until the chat ends or OpenWork quits.">
                  {kept.map(({ secret, destination }) => (
                    <DetailRow key={secret.id} title={secret.name} detail={<Mono>{destination}</Mono>}>
                      <RowAction action="Forget" label={`Forget ${secret.name}`} onClick={() => {
                        setKept((current) => current.filter((entry) => entry.secret.id !== secret.id));
                        setGrants((current) => current.filter((grant) => !("keptId" in grant && grant.keptId === secret.id)));
                      }} />
                    </DetailRow>
                  ))}
                </Group>
              ) : null}
              <Group
                title="Kept out of the agent's terminal"
                count={count(terminal.length, "entry", "entries")}
                footnote="The agent named these as sources of private values, so its own terminal refuses them and it uses the card instead. Set by your organization."
              >
                {terminal.map(({ program, general }) => (
                  <DetailRow key={program} title={<Mono>{program}</Mono>} detail={general
                    ? "Not refused. An earlier version recorded this general-purpose program whole. Only an exact command it is named with from now on is refused."
                    : "Every use of this program is refused."}>
                    {general ? (
                      <RowAction action="Remove" label={`Let the agent run ${program} in its terminal again`} onClick={() => setTerminal((current) => current.filter((entry) => entry.program !== program))} />
                    ) : <span className="ml-auto shrink-0"><OrganizationSet /></span>}
                  </DetailRow>
                ))}
              </Group>
              <Group title="Recent fills" footnote="Since OpenWork started. No value is recorded.">
                {RECENT.map(({ use, answer, approval, at }) => {
                  const secret = use.secrets[0];
                  const program = secret.source.kind === "command" ? secret.source.command[0] : undefined;
                  const outcome = resolve({ policy: POLICIES.open, member: MEMBERS.maya, chat: CHAT, use });
                  const result = outcome.result === "blocked" ? <OrganizationSet>Blocked by your organization</OrganizationSet>
                    : answer === "declined" ? "You said no" : "Filled";
                  return (
                    <DetailRow key={at} title={<Mono>{target(use.place)}</Mono>} detail={<>The {field(secret, use.place)} field, {program ? <>from a command (<Mono>{program}</Mono>)</> : secret.source.kind === "paste" ? "pasted" : "kept for the chat"}{approval ? `, ${approval}` : null}</>}>
                      <span className="ml-auto shrink-0 text-sm text-muted-foreground">
                        {result} · <time dateTime={at}>{new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time>
                      </span>
                    </DetailRow>
                  );
                })}
              </Group>
            </LayoutSection>
          </SettingsFrame>
        </Stage>
        <Stage label="Where each part goes" className="min-[1280px]:sticky min-[1280px]:top-4 min-[1280px]:pt-1">
          <div className="flex flex-col gap-1 border-y border-border py-2.5">
            <Metric label="Lists" today="6" proposed="1 secret list + Activity" />
            <Metric label="Defaults" today="3 switches" proposed="1 Ask dial" />
          </div>
          <Table className="table-fixed" aria-label="Where today's private-value settings go in the proposal">
            <colgroup><col className="w-[44%]" /><col /></colgroup>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead scope="col" className="h-8 px-2 text-xs">Today</TableHead>
                <TableHead scope="col" className="h-8 px-2 text-xs">Proposed</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {MAPPING.map(({ today, target: destination, detail }) => (
                <TableRow key={today} className="hover:bg-transparent">
                  <TableHead scope="row" className="h-auto whitespace-normal wrap-anywhere px-2 py-2.5 align-top text-xs font-medium text-foreground">{today}</TableHead>
                  <TableCell className="whitespace-normal wrap-anywhere px-2 py-2.5 align-top">
                    <div className="text-xs font-medium text-foreground">{destination}</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">{detail}</div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Stage>
      </div>
      <Notes items={[
        "Six separate lists collapse into one secret-centric list plus Activity.",
        "One Ask dial replaces guesswork over which switch or list controls prompts.",
      ]} />
    </>
  );
}

export default defineCase({
  id: "settings-today",
  group: "Settings",
  title: "Settings today",
  summary: "Settings > Permissions > Private values as it ships: three switches and five lists.",
  built: true,
  Component: SettingsToday,
});
