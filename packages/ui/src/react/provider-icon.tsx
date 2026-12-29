/** @jsxImportSource react */
import { useEffect, useState } from "react";

import { isOpaqueProviderId, providerLogoCandidates } from "./provider-logo-src";
import { OpenWorkMark } from "./openwork-mark";

export type ProviderIconProps = {
  providerId?: string | null;
  providerName?: string | null;
  baseUrl?: string | null;
  className?: string;
  size?: number;
  monogramClassName?: string;
};

export function ProviderIcon(props: ProviderIconProps) {
  const size = props.size ?? 16;
  const normalizedId = props.providerId?.trim().toLowerCase() ?? "";
  const normalizedName = props.providerName?.trim().toLowerCase() ?? "";
  const opaqueId = isOpaqueProviderId(normalizedId);
  const hasProviderFamily = (family: string) =>
    opaqueId ? normalizedName.includes(family) : normalizedId === family;

  const isAnthropic = hasProviderFamily("anthropic") || hasProviderFamily("claude-agent");
  const isOpenAI = hasProviderFamily("openai");
  const isOpenCode = hasProviderFamily("opencode");
  const isOpenWork = hasProviderFamily("openwork");
  const isBedrock = hasProviderFamily("bedrock") || normalizedId === "amazon-bedrock"
    || normalizedId === "amazon-bedrock-mantle" || (opaqueId && normalizedName.includes("aws"));
  const isAzure = hasProviderFamily("azure") || normalizedId === "azure-openai";
  const isLiteLLM = hasProviderFamily("litellm");
  const isTrueFoundry = hasProviderFamily("truefoundry");
  const isKilo = normalizedId === "kilo" || normalizedId === "kilo-free";
  const hasInlineMark = isAnthropic || isOpenAI || isOpenCode || isOpenWork
    || isBedrock || isAzure || isLiteLLM || isTrueFoundry || isKilo;

  const candidates = hasInlineMark
    ? []
    : providerLogoCandidates({ providerId: props.providerId, providerName: props.providerName, baseUrl: props.baseUrl });
  const [candidateIndex, setCandidateIndex] = useState(0);

  useEffect(() => {
    setCandidateIndex(0);
  }, [normalizedId, normalizedName, props.baseUrl]);

  const logoUrl = candidates[candidateIndex];

  const fallbackLetters = (() => {
    if (opaqueId) {
      const words = normalizedName.match(/[\p{L}\p{N}]+/gu) ?? [];
      const [first, second] = words;
      if (!first) return "AI";
      if (second) return `${Array.from(first)[0]}${Array.from(second)[0]}`.toUpperCase();
      const letters = Array.from(first).slice(0, 2);
      return letters.length === 2 ? letters.join("").toUpperCase() : "AI";
    }
    if (normalizedId === "openrouter") return "OR";
    if (normalizedId === "deepseek") return "DS";
    if (normalizedId === "google") return "GO";
    if (normalizedId.length >= 2) return normalizedId.substring(0, 2).toUpperCase();
    return "AI";
  })();

  return (
    <div
      className={props.className}
      style={{ display: "flex", flexShrink: 0, alignItems: "center", justifyContent: "center", borderRadius: 6, width: `${size}px`, height: `${size}px` }}
    >
      {isBedrock ? (
        <svg viewBox="0 0 24 24" role="img" width={size} height={size}>
          <text
            x="12"
            y="13"
            textAnchor="middle"
            fontSize="11.5"
            fontWeight="700"
            letterSpacing="-0.4"
            fontFamily="system-ui, -apple-system, sans-serif"
            fill="currentColor"
          >
            aws
          </text>
          <path
            d="M3.5 16.6c5 3 12 3 17 0"
            fill="none"
            stroke="#FF9900"
            strokeWidth="1.7"
            strokeLinecap="round"
          />
        </svg>
      ) : isAzure ? (
        <svg viewBox="0 0 24 24" role="img" width={size} height={size}>
          <rect x="3" y="3" width="8.5" height="8.5" fill="#F25022" />
          <rect x="12.5" y="3" width="8.5" height="8.5" fill="#7FBA00" />
          <rect x="3" y="12.5" width="8.5" height="8.5" fill="#00A4EF" />
          <rect x="12.5" y="12.5" width="8.5" height="8.5" fill="#FFB900" />
        </svg>
      ) : isLiteLLM ? (
        <svg viewBox="0 0 372.14 371.53" role="img" width={size} height={size} fill="currentColor">
          <path d="M296.11,254.16c7.79-1.07,7.43-12.43.39-13.28-6.58-.79-14.5.86-21.17-.23l-50.86.37c-7.25,2.25-6.45,12.27,1.1,13.28l70.54-.14Z" />
          <path d="M309.42,196.83c-35.23-15.22-72.84-26.08-109.96-35.87-33.05-8.71-69.92-16.92-103.8-21.32-31.89-4.14-63.43-3.41-95.51-3.23v6.54c36.23-.59,71.45.42,107.34,5.91,48.38,7.41,99.06,19.56,145.78,33.98,27.15,8.38,53.59,18.79,79.2,31.01l.1,67.98c12.46-2,31.2-8.81,39.28-20.3l-.04-24.63c-10.86-17.17-45.21-32.66-62.4-40.09Z" />
          <path d="M14.79,115.72c-.07.12-.14.23-.21.35,23.36.36,46.79,1.59,69.97,4.75,36.98,5.04,75.62,13.61,111.4,24.06,17.99,5.25,35.13,13.22,54.25,12.22,4.13-.22,8.25-1.11,12.36-1.52l-.56-.73c-22.47-16.17-52.91-34.43-91.33-48.5C101.55,81.06,39.38,81.29.08,85.13l.05,31.74c3.47-.28,6.94-.56,10.39-.99,1.4-.02,2.84-.06,4.28-.16Z" />
          <path d="M333.75-.37L37.67.08C16.84.11-.03,17.02,0,37.85l.06,39.13c27.48-4.04,66.25-6.26,112.14,2.78,1.52.3,6.38,1.29,12.73,2.77,54.99,12.83,104.51,41.22,151.11,71.93,22.76,14.99,46.61,30.85,68.19,47.42,8.92,6.85,19.82,15.04,27.57,24.61l-.29-189.2c-.03-20.83-16.94-37.69-37.77-37.66Z" />
          <path d="M92.09,245.59h6.39s0,.03,0,.03l57.07-.09-48.14-66.6c-.53-.87-3.85-2.78-4.61-2.78h-4.75s0,.18,0,.18h-6.06s0-.09,0-.09l-91.76.14.11,69.62,91.76-.14v-.28Z" />
          <path d="M.4,298.26l.05,35.68c.03,20.83,16.94,37.69,37.77,37.66l296.08-.45c20.83-.03,37.69-16.94,37.66-37.77l-.09-59.31c-17.35,19.08-52.22,22.16-75.65,23.75l-295.82.45Z" />
          <path d="M159.06,253.3c-20.19.1-40.38.04-60.58.04v.26s-42.72.07-42.72.07c-.83.12-1.69.18-2.17,0l-53.25.08v9.76s166.32-.25,166.32-.25c-1.47-1.7-5.76-9.61-7.6-9.96Z" />
        </svg>
      ) : isTrueFoundry ? (
        <svg viewBox="0 0 28 28" role="img" width={size} height={size}>
          <path d="M27.6496 4.0957C27.6718 4.21683 27.7133 4.33815 27.7133 4.45928C27.7165 9.49635 27.7138 14.5334 27.7223 19.5703C27.7228 19.8426 27.6185 19.9727 27.3974 20.0949C25.3551 21.2246 23.3182 22.3646 21.28 23.5022C21.169 23.5641 21.0605 23.6308 20.9509 23.6952C20.922 23.5347 20.868 23.3744 20.8677 23.2139C20.8622 20.9142 20.8643 18.6145 20.8629 16.3148C20.8629 16.1666 20.85 16.0183 20.8417 15.8413C20.7392 15.8804 20.6854 15.8936 20.6383 15.9199C18.4555 17.138 16.2732 18.3574 14.0908 19.5766C14.0637 19.5687 14.0363 19.5606 14.0092 19.5526C14.0099 17.148 14.0086 14.7437 14.015 12.3393C14.0155 12.1138 14.0651 11.8884 14.0919 11.6631C14.8344 11.2527 15.5781 10.8442 16.3194 10.4314C19.3834 8.72518 22.447 7.01861 25.5096 5.3097C26.226 4.90999 26.9366 4.50061 27.6496 4.0957Z" fill="#1F009D" />
          <path d="M14.0096 19.5525C14.0368 19.5606 14.0641 19.5685 14.0913 19.5765C14.0622 19.7435 14.0133 19.9097 14.0082 20.0772C13.9959 20.4763 14.004 20.8762 14.004 21.2759C14.004 23.1598 14.0054 25.0437 14.0017 26.9276C14.0013 27.1191 14.0574 27.3382 13.8367 27.4644C11.7001 26.271 9.56439 25.0761 7.4269 23.8843C5.58585 22.858 3.7418 21.8374 1.90163 20.8093C1.38376 20.52 0.875061 20.2133 0.362305 19.9147C0.364775 19.6858 0.369186 19.457 0.369363 19.2282C0.369539 14.4362 0.369539 9.64445 0.369539 4.85251C0.369539 4.72368 0.361775 4.59432 0.373421 4.46657C0.381714 4.37585 0.41665 4.28782 0.451234 4.15381C0.697555 4.29104 0.904527 4.40699 1.11185 4.52186C2.12643 5.08368 3.14223 5.64299 4.15522 6.20732C5.15585 6.76467 6.15401 7.32703 7.15323 7.88724C7.15059 10.4179 7.14688 12.9486 7.14953 15.4795C7.14971 15.5996 7.20793 15.7196 7.23899 15.8397C9.37912 17.0349 11.5191 18.2308 13.6608 19.4232C13.7681 19.4828 13.893 19.5101 14.0096 19.5525Z" fill="#6DCAFF" />
          <path d="M7.23903 15.8397C7.2078 15.7197 7.14975 15.5996 7.14957 15.4796C7.14692 12.9489 7.1508 10.4182 7.15327 7.88729C8.62996 7.07838 10.1084 6.2725 11.583 5.45965C12.3378 5.04347 13.0861 4.61495 13.8373 4.19215C13.9901 4.12094 14.1475 4.05814 14.2952 3.97744C16.343 2.85917 18.3919 1.74304 20.4334 0.613135C20.7065 0.461944 20.9176 0.4394 21.2062 0.596674C23.2179 1.69223 25.2414 2.76541 27.26 3.84826C27.395 3.92072 27.5199 4.01287 27.6494 4.09589C26.9364 4.5008 26.2258 4.91017 25.5098 5.30971C22.4474 7.01862 19.3835 8.72519 16.3195 10.4314C15.5783 10.8442 14.8346 11.2527 14.0921 11.6631C13.9327 11.61 13.7614 11.5796 13.6164 11.5001C12.6246 10.9558 11.638 10.4012 10.6498 9.85009C9.67383 9.3058 8.6986 8.76026 7.72091 8.2192C7.59157 8.14763 7.44971 8.0995 7.30696 8.03741C7.20056 8.4586 7.16527 13.4694 7.23903 15.8397Z" fill="#5429FF" />
          <path d="M13.8365 27.4644C14.0571 27.3382 14.0012 27.1191 14.0015 26.9276C14.0052 25.0437 14.0038 23.1598 14.0038 21.2759C14.0038 20.8764 13.9957 20.4765 14.0081 20.0772C14.0133 19.9095 14.0622 19.7433 14.0912 19.5765C16.2735 18.3573 18.4558 17.138 20.6386 15.9199C20.6855 15.8937 20.7395 15.8803 20.842 15.8413C20.8503 16.0183 20.863 16.1664 20.8632 16.3147C20.8644 18.6145 20.8623 20.9142 20.868 23.2139C20.8683 23.3744 20.9221 23.5347 20.9513 23.6952C19.6464 24.4202 18.3416 25.1446 17.0371 25.8702C16.1138 26.3837 15.1917 26.8995 14.2678 27.4121C14.1335 27.4866 13.9954 27.5764 13.8365 27.4644Z" fill="#B9E5FF" />
          <path d="M13.8373 4.19227C13.086 4.61525 12.3378 5.04359 11.583 5.45977C10.1084 6.27262 8.63015 7.07868 7.15328 7.88741C6.15406 7.3272 5.15608 6.76484 4.15527 6.2075C3.14211 5.64317 2.1263 5.08385 1.1119 4.52203C0.904576 4.40716 0.697603 4.2914 0.451283 4.15398C0.416699 4.288 0.381763 4.37603 0.37347 4.46674C0.361824 4.59467 0.369588 4.72422 0.369588 4.85286C0.369588 9.6448 0.369588 14.4366 0.369235 19.2285C0.369235 19.4574 0.364647 19.6862 0.362177 19.915C0.336239 19.7479 0.287716 19.5806 0.28754 19.4135C0.283658 14.4636 0.28754 9.51365 0.277835 4.5639C0.277129 4.20051 0.399231 4.00118 0.718601 3.83282C2.70822 2.78432 4.69026 1.72044 6.66611 0.645643C7.00048 0.463677 7.25333 0.46654 7.59599 0.662104C9.45151 1.72098 11.327 2.74406 13.1934 3.78361C13.415 3.90707 13.6231 4.05558 13.8373 4.19227Z" fill="#99DAFF" />
          <path d="M7.23899 15.8396C7.16523 13.4692 7.20052 8.4583 7.30674 8.03711C7.44967 8.0992 7.59153 8.14733 7.72069 8.2189C8.69838 8.75996 9.67361 9.3055 10.6495 9.84979C11.6378 10.4009 12.6243 10.9555 13.6163 11.4998C13.7614 11.5794 13.9329 11.6097 14.092 11.6628C14.0652 11.8883 14.0158 12.1135 14.0151 12.339C14.0087 14.7434 14.01 17.1479 14.0093 19.5523C13.8926 19.5099 13.7679 19.4825 13.6606 19.4228C11.5191 18.2309 9.3793 17.0348 7.23899 15.8396Z" fill="#2900CE" />
        </svg>
      ) : isOpenAI ? (
        <svg
          role="img"
          viewBox="0 0 24 24"
          xmlns="http://www.w3.org/2000/svg"
          fill="currentColor"
          width={size}
          height={size}
        >
          <path d="M22.28 9.82a5.98 5.98 0 0 0-.52-4.91 6.05 6.05 0 0 0-6.51-2.9A6.07 6.07 0 0 0 4.98 4.18a5.98 5.98 0 0 0-4 2.9 6.05 6.05 0 0 0 .74 7.1 5.98 5.98 0 0 0 .51 4.91 6.05 6.05 0 0 0 6.51 2.9A5.98 5.98 0 0 0 13.26 24a6.06 6.06 0 0 0 5.77-4.21 5.99 5.99 0 0 0 4-2.9 6.06 6.06 0 0 0-.75-7.07zm-9.02 12.61a4.48 4.48 0 0 1-2.88-1.04l.14-.08 4.78-2.76a.79.79 0 0 0 .39-.68v-6.74l2.02 1.17a.07.07 0 0 1 .04.05v5.58a4.5 4.5 0 0 1-4.49 4.49zm-9.66-4.13a4.47 4.47 0 0 1-.53-3.01l.14.09 4.78 2.76a.77.77 0 0 0 .78 0l5.84-3.37v2.33a.08.08 0 0 1-.03.06l-4.84 2.79A4.5 4.5 0 0 1 3.6 18.3zM2.34 7.9a4.49 4.49 0 0 1 2.37-1.97v5.68a.77.77 0 0 0 .39.68l5.81 3.35-2.02 1.17a.08.08 0 0 1-.07 0l-4.83-2.79A4.5 4.5 0 0 1 2.34 7.87zm16.6 3.86-5.83-3.39 2.02-1.16a.08.08 0 0 1 .07 0l4.83 2.79a4.49 4.49 0 0 1-.68 8.1v-5.68a.79.79 0 0 0-.41-.67zm2.01-3.02-.14-.09-4.77-2.78a.78.78 0 0 0-.79 0L9.41 9.23V6.9a.07.07 0 0 1 .03-.06l4.83-2.79a4.5 4.5 0 0 1 6.68 4.66zM8.31 12.86l-2.02-1.16a.08.08 0 0 1-.04-.06V6.07a4.5 4.5 0 0 1 7.38-3.45l-.14.08-4.78 2.76a.79.79 0 0 0-.39.68zm1.1-2.37 2.6-1.5 2.61 1.5v3l-2.6 1.5-2.61-1.5Z" />
        </svg>
      ) : isAnthropic ? (
        <svg
          role="img"
          viewBox="0 0 24 24"
          xmlns="http://www.w3.org/2000/svg"
          fill="currentColor"
          width={size}
          height={size}
        >
          <path d="M17.304 3.541h-3.672l6.696 16.918H24Zm-10.608 0L0 20.459h3.744l1.369-3.553h7.005l1.369 3.553h3.744L10.536 3.541Zm-.371 10.223 2.291-5.946 2.291 5.946Z" />
        </svg>
      ) : isOpenCode ? (
        <svg
          role="img"
          viewBox="0 0 24 24"
          xmlns="http://www.w3.org/2000/svg"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          width={size}
          height={size}
        >
          <path d="M12 2L2 7l10 5 10-5-10-5Z" />
          <path d="M2 17l10 5 10-5" />
          <path d="M2 12l10 5 10-5" />
        </svg>
      ) : isOpenWork ? (
        <OpenWorkMark size={size} />
      ) : isKilo ? (
        <svg viewBox="0 0 16 16" role="img" width={size} height={size} fill="currentColor">
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M16 16H0V0H16V16ZM10.09 10.09H8.7V12.27L9.64 13.22H11.83V11.83H10.09L10.09 10.09ZM13.22 9.64L12.27 8.7H10.09V10.09H11.83L11.83 11.83H13.22L13.22 9.64ZM7.3 8.7H5.91V10.09H7.3V8.7ZM2.78 12.27L3.73 13.22H7.3V11.83H4.17V8.7H2.78L2.78 12.27ZM11.64 5.91V3.73L10.7 2.78H8.7V4.17H10.25V5.91H8.7V7.3H13.22V5.91H11.64ZM4.17 2.78H2.78V7.3H4.17V5.74H5.91V7.3H7.3V5.74L5.91 4.35H4.17V2.78ZM7.3 2.78H5.91L5.91 4.35H7.3V2.78Z"
          />
        </svg>
      ) : logoUrl ? (
        <img
          src={logoUrl}
          alt=""
          loading="lazy"
          width={size}
          height={size}
          style={{ width: `${size}px`, height: `${size}px`, objectFit: "contain" }}
          onError={() => setCandidateIndex((index) => index + 1)}
        />
      ) : (
        <div
          className={props.monogramClassName}
          style={{
            display: "flex", width: "100%", height: "100%", alignItems: "center", justifyContent: "center", borderRadius: 4, fontWeight: 700, letterSpacing: "-0.01em",
            fontSize: `${Math.max(8, size * 0.45)}px`,
            ...(props.monogramClassName ? {} : { backgroundColor: "rgba(127, 127, 127, 0.14)", color: "rgba(60, 60, 67, 0.8)" }),
          }}
        >
          {fallbackLetters}
        </div>
      )}
    </div>
  );
}

export { isOpaqueProviderId, providerLogoCandidates } from "./provider-logo-src";
export { OpenWorkMark } from "./openwork-mark";
