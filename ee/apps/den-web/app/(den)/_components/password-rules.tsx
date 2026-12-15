import { Check, Circle } from "lucide-react";
import { passwordRuleStates } from "../_lib/password-rules";

export function PasswordRules({ id, password }: { id: string; password: string }) {
  return (
    <ul id={id} className="m-0 grid list-none gap-1 p-0 text-sm text-[var(--dls-text-secondary)]">
      {passwordRuleStates(password).map((rule) => (
        <li
          key={rule.id}
          className="flex items-center gap-2"
          data-met={rule.met ? "true" : "false"}
        >
          {rule.met ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Circle className="h-3.5 w-3.5" aria-hidden="true" />}
          <span>{rule.label}</span>
          <span className="sr-only">{rule.met ? "met" : "not met"}</span>
        </li>
      ))}
    </ul>
  );
}
