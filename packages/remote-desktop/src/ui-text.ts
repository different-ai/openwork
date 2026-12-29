type TextParams = Record<string, string | number>;
export type TranslateText = (text: string, params?: TextParams) => string;

function fillText(text: string, params: TextParams = {}): string {
  return Object.entries(params).reduce((filled, [name, value]) => filled.split(`{${name}}`).join(String(value)), text);
}

let translate: TranslateText = fillText;

export function setRemoteDesktopTranslate(next: TranslateText) {
  translate = next;
}

export function uiText(text: string, params?: TextParams): string {
  return translate(text, params);
}
