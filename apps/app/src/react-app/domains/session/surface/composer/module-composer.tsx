import type { Ref } from "react";
import type { ComposerView as View } from "@openwork/types/modules";
import type { useNativeDictation } from "@openwork/ui/react";
import { LexicalPromptEditor, type LexicalPromptEditorHandle } from "./editor";
import { NativeDictationControl } from "./native-dictation-control";
import { ComposerSendButton } from "./composer-send-button";
import { composerControls } from "@/react-app/kernel/modules/composer-policy";

export function ComposerView({ view, editorRef, text, dictation, onChange, onSubmit, disabled, label }: {
  view: View;
  editorRef: Ref<LexicalPromptEditorHandle>;
  text: string;
  dictation: ReturnType<typeof useNativeDictation>;
  onChange: (value: string, pastedSlash: boolean) => void;
  onSubmit: (options: { queue: boolean }) => Promise<void>;
  disabled: boolean;
  label: string;
}) {
  const ready = Boolean(text.trim()) && !dictation.active;
  const controls = composerControls({
    surface: "view", combined: view.voice.when === "empty", ready,
    recording: dictation.active, recovering: Boolean(dictation.error),
  });
  return <div ref={controls.attach} data-public-composer="" data-module-composer={view.layout} className={view.layout === "row"
    ? "flex min-w-0 items-center gap-2" : "flex min-w-0 flex-col gap-2"}>
    <div className="min-w-0 flex-1">
      <LexicalPromptEditor ref={editorRef} value={text} mentions={{}} submitDisabled={disabled}
        placeholder={view.placeholder} onChange={onChange} onSubmit={onSubmit} />
    </div>
    <div data-composer-actions className="flex shrink-0 items-center justify-end gap-1.5">
      {controls.voice && <NativeDictationControl dictation={dictation} disabled={disabled} text={text}
        showLabel={view.voice.appearance === "label"} />}
      {controls.send && <ComposerSendButton mode="send" ready={ready} label={label}
        disabled={disabled || !ready} onClick={() => void onSubmit({ queue: false })} />}
    </div>
  </div>;
}
