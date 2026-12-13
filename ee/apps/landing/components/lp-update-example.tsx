import { GoogleDriveMark, LinearMark, SlackMark } from "./lp-service-marks";

const steps = [
  { icon: LinearMark, name: "Linear", action: "Find the issues closed last week." },
  { icon: GoogleDriveMark, name: "Google Drive", action: "Read the latest revenue spreadsheet." },
  { icon: SlackMark, name: "Slack", action: "Draft a post for #launch and wait for approval." }
];

export function LpUpdateExample() {
  return (
    <figure className="border-y border-[var(--lp-border)] py-5">
      <figcaption className="mb-3 text-sm text-[var(--lp-muted)]">Example skill · Weekly update</figcaption>
      <ol className="divide-y divide-[var(--lp-border)]">
        {steps.map(({ icon: Icon, name, action }) => (
          <li key={name} className="grid items-center gap-x-4 gap-y-1 py-4 sm:grid-cols-[155px_1fr]">
            <span className="flex items-center gap-3 font-medium text-[var(--lp-ink)]"><Icon className="size-5" />{name}</span>
            <span className="text-[15px] leading-6 text-[var(--lp-body)]">{action}</span>
          </li>
        ))}
      </ol>
    </figure>
  );
}
