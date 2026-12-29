import type { PointerEventHandler } from "react";
import { ArrowUp, LoaderCircle, Square } from "lucide-react";
import { PublicPart } from "@/react-app/kernel/modules/public-part";

export type ComposerSendButtonMode = "send" | "stop" | "stopping" | "preparing";

export function ComposerSendButton({
  mode,
  label: nativeLabel,
  showLabel,
  disabled: blocked,
  persistentActive,
  ready,
  onClick,
  onPointerDown,
}: {
  mode: ComposerSendButtonMode;
  label: string;
  showLabel?: boolean;
  disabled: boolean;
  persistentActive?: boolean;
  ready: boolean;
  onClick?: () => void;
  onPointerDown?: PointerEventHandler<HTMLButtonElement>;
}) {
  const disabled = blocked && !(persistentActive && mode === "stop");
  const busy = mode === "stopping" || mode === "preparing";
  const labeled = showLabel && mode === "send";
  const editable = mode === "send" && !disabled;
  const iconMotion = "col-start-1 row-start-1 transition-[opacity,scale] duration-150 ease-out motion-reduce:transition-none motion-reduce:scale-100";
  return <PublicPart path="composer.submit" active={editable} value={{ label: mode === "send" ? nativeLabel : "", Icon: ArrowUp, disabled, mode }}>
    {(part) => {
      const label = editable ? part.label : nativeLabel;
      const Icon = editable ? part.Icon : ArrowUp;
      return (
        <button
          type="button"
          onPointerDown={onPointerDown}
          onClick={onClick}
          disabled={disabled}
          data-public-ui="composer.button.send"
          aria-label={label}
          aria-busy={busy || undefined}
          className={`inline-flex h-9 max-h-9 ${labeled ? "max-w-full gap-1.5 px-3 text-sm font-medium" : "w-9"} shrink-0 items-center justify-center rounded-full transition-[background-color,color,scale] duration-150 ease-out enabled:active:scale-95 motion-reduce:enabled:active:scale-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none motion-reduce:scale-100 ${
            mode === "stopping"
              ? "cursor-wait bg-[var(--dls-accent)] text-[var(--dls-accent-fg)]"
              : mode === "stop"
                ? "bg-[var(--dls-accent)] text-[var(--dls-accent-fg)] hover:bg-[var(--dls-accent-hover)]"
                : !ready || disabled || mode === "preparing"
                  ? "bg-gray-4 text-gray-10"
                  : "bg-[var(--dls-accent)] text-[var(--dls-accent-fg)] hover:bg-[var(--dls-accent-hover)]"
          }`}
          title={label}
        >
          <span className="grid place-items-center" aria-hidden="true">
            <span className={`${iconMotion} ${busy ? "scale-100 opacity-100" : "scale-75 opacity-0"}`}>
              <LoaderCircle size={15} className={busy ? "animate-spin motion-reduce:animate-none" : undefined} />
            </span>
            <Square size={12} fill="currentColor" className={`${iconMotion} ${mode === "stop" ? "scale-100 opacity-100" : "scale-75 opacity-0"}`} />
            <Icon size={15} className={`${iconMotion} ${!busy && mode !== "stop" ? "scale-100 opacity-100" : "scale-75 opacity-0"}`} />
          </span>
          <span className={labeled ? "truncate" : "sr-only"}>{label}</span>
        </button>
      );
    }}
  </PublicPart>;
}
