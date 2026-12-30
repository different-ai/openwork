import { useState } from "react";

import { useHostSubmit } from "@/react-app/kernel/modules/host-submit";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

type AgentChoiceBase = {
  id: string;
  label: string;
  disabled?: boolean;
};

type AgentTextChoice = AgentChoiceBase & {
  onSubmit: (text: string) => Promise<boolean>;
};

export type AgentChoice = (AgentChoiceBase & {
  muted?: boolean;
  onSelect: () => void;
}) | AgentTextChoice;

export function AgentChoices(props: { starters?: boolean; busy?: boolean; title?: string; choices: AgentChoice[]; description?: string | null }) {
  return (
    <div data-agent-choices className="w-full max-w-[560px] rounded-2xl border border-dls-border bg-dls-surface px-4 py-3">
      {props.title ? <p className="pb-1 text-[13px] font-medium text-dls-text">{props.title}</p> : null}
      {props.description ? <p className="pb-1 text-xs text-dls-secondary">{props.description}</p> : null}
      <div className="flex flex-col">
        {props.choices.map((choice, index) => {
          if ("onSubmit" in choice) return <AgentTextChoiceRow key={choice.id} choice={choice} index={index} />;
          const button = ({ label, invoke }: { label: string; invoke: () => void }) => (
            <button
              type="button"
              data-agent-choice={choice.id}
              disabled={choice.disabled}
              onClick={invoke}
              className={cn(
                "group/choice -mx-2 flex items-center gap-3 rounded-lg px-2 py-1.5 text-left text-[13px] transition-colors hover:bg-dls-hover focus-visible:bg-dls-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-60",
                choice.muted ? "text-dls-secondary" : "text-dls-text",
              )}
            >
              <ChoiceLetter index={index} />
              <span className="min-w-0 truncate">{label}</span>
            </button>
          );
          const value = { label: choice.label, invoke: choice.onSelect };
          if (props.starters) {
            if (choice.id === "watch") return <PublicPart key={choice.id} path="agents.chat.starters.watch" value={value}>{button}</PublicPart>;
            if (choice.id === "morning") return <PublicPart key={choice.id} path="agents.chat.starters.morning" value={value}>{button}</PublicPart>;
            if (choice.id === "follow") return <PublicPart key={choice.id} path="agents.chat.starters.follow" value={value}>{button}</PublicPart>;
            if (choice.id === "else") return <PublicPart key={choice.id} path="agents.chat.starters.other" value={value}>{button}</PublicPart>;
          }
          return <PublicPart key={choice.id} path="agents.chat.proposal" value={{ disabled: Boolean(choice.disabled), busy: Boolean(props.busy) }}>
            {button(value)}
          </PublicPart>;
        })}
      </div>
    </div>
  );
}

function ChoiceLetter({ index }: { index: number }) {
  return (
    <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center rounded-md border border-dls-border bg-dls-surface text-[11px] font-medium text-dls-secondary group-hover/choice:border-gray-8">
      {String.fromCharCode(65 + index)}
    </span>
  );
}

function AgentTextChoiceRow({ choice, index }: { choice: AgentTextChoice; index: number }) {
  const submit = useHostSubmit();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const disabled = choice.disabled || sending;
  const trimmed = text.trim();

  return (
    <PublicPart path="agents.chat.proposal.responseForm" value={{ disabled: Boolean(disabled) }}>
      <form
        data-agent-choice={choice.id}
        className="-mx-2 flex items-center gap-3 px-2 py-1.5"
        onSubmit={async (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!submit.accepts(event)) return;
          if (disabled || !trimmed) return;
          setSending(true);
          try {
            if (await choice.onSubmit(trimmed)) setText("");
          } finally {
            setSending(false);
          }
        }}
      >
        <ChoiceLetter index={index} />
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <PublicPart path="agents.chat.proposal.answer" value={{ placeholder: choice.label, disabled: Boolean(disabled) }}>
            {({ placeholder }) => (
              <Input onKeyDown={submit.enter}
                aria-label={choice.label}
                placeholder={placeholder}
                value={text}
                onChange={(event) => setText(event.target.value)}
                disabled={disabled}
              />
            )}
          </PublicPart>
          <Button ref={submit.button} type="submit" variant="secondary" disabled={disabled || !trimmed} aria-label={t("agents.chat_send")}>
            {t("question_modal.custom_answer_send")}
          </Button>
        </div>
      </form>
    </PublicPart>
  );
}
