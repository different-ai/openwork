import type { DictationMessages } from "@openwork/ui/react";
import { t } from "@/i18n";

export const localizedDictationMessages: DictationMessages = {
  get modelUnavailable() { return t("dictation.model_unavailable"); },
  get finalizationTimeout() { return t("dictation.finalization_timeout"); },
  get allowMicrophone() { return t("dictation.allow_microphone"); },
  get connectMicrophone() { return t("dictation.connect_microphone"); },
  get noSpeech() { return t("dictation.no_speech"); },
  get unsupportedLanguage() { return t("dictation.unsupported_language"); },
  get recognitionFailed() { return t("dictation.recognition_failed"); },
  get startFailed() { return t("dictation.start_failed"); },
  get localStartFailed() { return t("dictation.local_start_failed"); },
  get pressWindowsShortcut() { return t("dictation.press_windows_shortcut"); },
  get enableSystemDictation() { return t("dictation.enable_system_dictation"); },
  get systemDictationFailed() { return t("dictation.system_dictation_failed"); },
  get dictateWithSystem() { return t("dictation.dictate_with_system"); },
  get stop() { return t("dictation.stop"); },
  get dictate() { return t("dictation.dictate"); },
  get dictateInBrowser() { return t("dictation.dictate_in_browser"); },
  get useWindowsShortcut() { return t("dictation.use_windows_shortcut"); },
  get useKeyboardShortcut() { return t("dictation.use_keyboard_shortcut"); },
  get unavailable() { return t("dictation.unavailable"); },
  get starting() { return t("dictation.starting"); },
  get microphoneLevel() { return t("dictation.microphone_level"); },
  get mode() { return t("dictation.mode"); },
  get modeDetail() { return t("dictation.mode_detail"); },
};
