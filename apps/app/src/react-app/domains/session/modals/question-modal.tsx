/** @jsxImportSource react */
import { useEffect, useEffectEvent, useReducer, useRef, useState } from "react";
import type { QuestionInfo } from "@opencode-ai/sdk/v2/client";
import { Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, HelpCircle, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import {
  isQuestionCollapseChord,
  QUESTION_COLLAPSE_PANEL_CLASS,
  questionCollapseChordLabel,
} from "@/react-app/domains/session/modals/question-collapse";

export type QuestionPanelProps = {
  questions: QuestionInfo[];
  busy: boolean;
  onReply: (answers: string[][]) => unknown;
  onDismiss?: () => void;
  collapsible?: boolean;
  requestId?: string;
  shortcutActive?: boolean;
  variant?: "composer" | "thread";
  inlineFlow?: { onUsed: () => void };
};

type QuestionState = {
  currentIndex: number;
  answers: string[][];
  currentSelection: string[];
  customInput: string;
  customAnswerActive: boolean;
  focusedOptionIndex: number;
};

type QuestionAction =
  | { type: "reset"; questionCount: number }
  | { type: "restore"; state: QuestionState }
  | { type: "setCustomInput"; value: string }
  | { type: "setCustomAnswerActive"; value: boolean }
  | { type: "setFocusedOptionIndex"; value: number }
  | { type: "moveFocusedOption"; direction: 1 | -1; optionsCount: number }
  | { type: "toggleMultipleOption"; option: string }
  | { type: "selectOption"; option: string }
  | { type: "answer"; index: number; answer: string[]; nextOptions: string[] | null }
  | { type: "back"; index: number; draft: string[]; previousOptions: string[] };

const initialQuestionState: QuestionState = {
  currentIndex: 0,
  answers: [],
  currentSelection: [],
  customInput: "",
  customAnswerActive: false,
  focusedOptionIndex: 0,
};

function questionReducer(state: QuestionState, action: QuestionAction): QuestionState {
  switch (action.type) {
    case "reset":
      return {
        currentIndex: 0,
        answers: new Array(action.questionCount).fill([]),
        currentSelection: [],
        customInput: "",
        customAnswerActive: false,
        focusedOptionIndex: 0,
      };
    case "restore":
      return action.state;
    case "setCustomInput":
      return { ...state, customInput: action.value };
    case "setCustomAnswerActive":
      return { ...state, customAnswerActive: action.value };
    case "setFocusedOptionIndex":
      return { ...state, focusedOptionIndex: action.value };
    case "moveFocusedOption":
      if (action.optionsCount <= 0) return state;
      return {
        ...state,
        focusedOptionIndex:
          (state.focusedOptionIndex + action.direction + action.optionsCount) %
          action.optionsCount,
      };
    case "toggleMultipleOption": {
      const selected = state.currentSelection.includes(action.option)
        ? state.currentSelection.filter((option) => option !== action.option)
        : [...state.currentSelection, action.option];
      return { ...state, currentSelection: selected };
    }
    case "selectOption":
      return { ...state, currentSelection: [action.option] };
    case "answer": {
      if (state.currentIndex !== action.index) return state;
      const answers = [...state.answers];
      answers[action.index] = action.answer;
      if (action.nextOptions === null) return { ...state, answers };
      return {
        ...state,
        answers,
        currentIndex: action.index + 1,
        ...pickedAndTyped(answers[action.index + 1], action.nextOptions),
      };
    }
    case "back": {
      if (state.currentIndex !== action.index || action.index === 0) return state;
      const answers = [...state.answers];
      answers[action.index] = action.draft;
      return {
        ...state,
        answers,
        currentIndex: action.index - 1,
        ...pickedAndTyped(answers[action.index - 1], action.previousOptions),
      };
    }
  }
}

function pickedAndTyped(answer: string[] | undefined, optionLabels: string[]) {
  const picked = (answer ?? []).filter((value) => optionLabels.includes(value));
  const typed = (answer ?? []).find((value) => !optionLabels.includes(value)) ?? "";
  return { currentSelection: picked, customInput: typed, customAnswerActive: typed.length > 0, focusedOptionIndex: 0 };
}

function optionLabels(question: QuestionInfo | undefined): string[] {
  return (question?.options ?? []).map((option) => option.label);
}

type QuestionDraft = { state: QuestionState; collapsed: boolean };

const questionDrafts = new Map<string, QuestionDraft>();
const QUESTION_DRAFT_LIMIT = 50;

function saveQuestionDraft(requestId: string, draft: QuestionDraft) {
  questionDrafts.delete(requestId);
  questionDrafts.set(requestId, draft);
  if (questionDrafts.size <= QUESTION_DRAFT_LIMIT) return;
  const oldest = questionDrafts.keys().next();
  if (!oldest.done) questionDrafts.delete(oldest.value);
}

export function typedQuestionAnswers(requestId: string, questions: QuestionInfo[], text: string): string[][] | null {
  const draft = questionDrafts.get(requestId)?.state;
  const index = draft?.currentIndex ?? 0;
  if (!questions[index] || questions[index].custom === false) return null;
  return questions.map((_, position) => position < index ? draft?.answers[position] ?? [] : position === index ? [text] : []);
}

export function clearQuestionDrafts() {
  questionDrafts.clear();
}

const QUESTION_TEXT_SCROLLS_IN_WINDOW_SHARE =
  "mt-1 max-h-[min(9rem,22vh)] overflow-y-auto pl-7.5 wrap-anywhere text-sm leading-6 text-gray-11";
const QUESTION_OPTIONS_SCROLL_IN_WINDOW_SHARE = "max-h-[min(18rem,40vh)] space-y-3 overflow-auto px-4 py-3";

export function QuestionPanel(props: QuestionPanelProps) {
  const draftKey = props.collapsible || props.inlineFlow ? props.requestId : undefined;
  const [state, dispatch] = useReducer(
    questionReducer,
    draftKey,
    (key) => (key ? questionDrafts.get(key)?.state : undefined) ?? initialQuestionState,
  );
  const [collapsed, setCollapsed] = useState(() => (draftKey ? questionDrafts.get(draftKey)?.collapsed === true : false));
  const loadedDraftKey = useRef(draftKey && questionDrafts.has(draftKey) ? draftKey : undefined);
  const loadingDraft = useRef(false);
  const settledDraftKey = useRef<string | undefined>(undefined);

  const advanceTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const clearAdvanceTimer = () => {
    if (advanceTimer.current !== undefined) clearTimeout(advanceTimer.current);
    advanceTimer.current = undefined;
  };

  const requestIdentity = props.requestId ?? props.questions;
  useEffect(() => {
    if (!draftKey) {
      dispatch({ type: "reset", questionCount: props.questions.length });
      return clearAdvanceTimer;
    }
    if (loadedDraftKey.current === draftKey) return clearAdvanceTimer;
    loadedDraftKey.current = draftKey;
    loadingDraft.current = true;
    const draft = questionDrafts.get(draftKey);
    if (draft) dispatch({ type: "restore", state: draft.state });
    else dispatch({ type: "reset", questionCount: props.questions.length });
    setCollapsed(draft?.collapsed === true);
    return clearAdvanceTimer;
  }, [draftKey, requestIdentity]);

  useEffect(() => {
    if (!draftKey || loadedDraftKey.current !== draftKey || settledDraftKey.current === draftKey) return;
    if (loadingDraft.current) {
      loadingDraft.current = false;
      return;
    }
    saveQuestionDraft(draftKey, { state, collapsed });
  }, [draftKey, state, collapsed]);

  const changeCollapsed = (next: boolean) => {
    setCollapsed(next);
  };
  const handleCollapseChord = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat || !isQuestionCollapseChord(event)) return;
    event.preventDefault();
    changeCollapsed(!collapsed);
  });
  const chordListening = Boolean(props.collapsible && props.shortcutActive);
  useEffect(() => {
    if (!chordListening) return;
    const handler = (event: KeyboardEvent) => handleCollapseChord(event);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [chordListening]);

  const stateRef = useRef(state);
  stateRef.current = state;
  const replying = useRef(false);

  const reply = (answers: string[][]) => {
    if (replying.current) return;
    replying.current = true;
    settledDraftKey.current = draftKey;
    if (draftKey) questionDrafts.delete(draftKey);
    let sent: unknown;
    try {
      sent = props.onReply(answers);
    } catch {
      replying.current = false;
      return;
    }
    void Promise.resolve(sent)
      .catch(() => {
        settledDraftKey.current = undefined;
        if (draftKey) saveQuestionDraft(draftKey, { state: stateRef.current, collapsed });
      })
      .finally(() => {
        replying.current = false;
      });
  };
  const dismiss = () => {
    settledDraftKey.current = draftKey;
    if (draftKey) questionDrafts.delete(draftKey);
    props.onDismiss?.();
  };
  const skip = () => {
    if (!props.inlineFlow) return dismiss();
    props.inlineFlow.onUsed();
    commitAnswer(state.currentIndex, []);
  };

  const currentQuestion = props.questions[state.currentIndex];
  const options = currentQuestion?.options ?? [];
  const isLastQuestion = state.currentIndex === props.questions.length - 1;
  const customAnswerEnabled = currentQuestion?.custom !== false;
  const textOnly = options.length === 0;
  const customAnswerVisible =
    customAnswerEnabled &&
    (textOnly || state.customAnswerActive || state.customInput.trim().length > 0);
  const canProceed = (() => {
    if (!currentQuestion) return false;
    if (customAnswerEnabled && state.customInput.trim().length > 0) return true;
    return state.currentSelection.length > 0;
  })();

  const draftAnswer = () => {
    const answer = state.currentSelection.filter(Boolean);
    if (customAnswerEnabled && state.customInput.trim()) answer.push(state.customInput.trim());
    return answer;
  };

  const commitAnswer = (index: number, answer: string[]) => {
    const latest = stateRef.current;
    if (latest.currentIndex !== index || replying.current) return;
    const next = props.questions[index + 1];
    if (next) {
      dispatch({ type: "answer", index, answer, nextOptions: optionLabels(next) });
      return;
    }
    const answers = [...latest.answers];
    answers[index] = answer;
    dispatch({ type: "answer", index, answer, nextOptions: null });
    reply(answers);
  };

  const handleNext = () => {
    if (!canProceed || !currentQuestion || props.busy) return;
    clearAdvanceTimer();
    commitAnswer(state.currentIndex, draftAnswer());
  };

  const canGoBack = state.currentIndex > 0;
  const goBack = () => {
    if (!canGoBack || props.busy || replying.current) return;
    clearAdvanceTimer();
    dispatch({
      type: "back",
      index: state.currentIndex,
      draft: draftAnswer(),
      previousOptions: optionLabels(props.questions[state.currentIndex - 1]),
    });
  };
  const backButton = canGoBack ? (
    <PublicPart path="session.question.back" value={{ label: t("common.back"), Icon: ChevronLeft, disabled: props.busy }}>
      {({ label, Icon }) => (
        <Button variant="ghost" size={props.variant === "thread" ? "xs" : "sm"} disabled={props.busy} onClick={goBack} data-question-back="">
          <Icon data-icon="inline-start" />
          {label}
        </Button>
      )}
    </PublicPart>
  ) : null;

  const toggleOption = (option: string) => {
    if (!currentQuestion || props.busy) return;
    if (currentQuestion.multiple) {
      dispatch({ type: "toggleMultipleOption", option });
      return;
    }
    dispatch({ type: "selectOption", option });
    clearAdvanceTimer();
    const index = state.currentIndex;
    advanceTimer.current = setTimeout(() => {
      advanceTimer.current = undefined;
      commitAnswer(index, [option]);
    }, 150);
  };

  const focusCustomInput = useRef(false);
  if (!currentQuestion) return null;

  const progress = { current: state.currentIndex + 1, total: props.questions.length };
  const counter = (
    <PublicPart path="session.question.progress" value={progress}>
      {t("question_modal.question_counter", undefined, progress)}
    </PublicPart>
  );

  if (props.variant === "thread") {
    const otherSelected = customAnswerEnabled && state.customAnswerActive;
    const questionTextId = `question-text-${props.requestId ?? "thread"}-${state.currentIndex}`;
    const described = options.some(({ description, label }) => description && description !== label);
    const controlClass = "inline-flex min-h-8 max-w-full cursor-pointer gap-2.5 text-start text-sm text-foreground transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 motion-reduce:transition-none disabled:cursor-not-allowed disabled:opacity-60";
    const choiceClass = described
      ? `${controlClass} w-full items-start rounded-lg px-2 py-0.5 hover:bg-muted/70 aria-checked:bg-muted`
      : `${controlClass} items-center rounded-full border border-foreground/15 px-3 py-1 hover:bg-muted aria-checked:border-foreground aria-checked:bg-muted`;
    const optionRole = currentQuestion.multiple ? "checkbox" : "radio";
    const selection = state.currentSelection.filter(Boolean);
    const tabStop = otherSelected ? options.length : Math.max(0, options.findIndex(({ label }) => selection.includes(label)));
    const indicator = (selected: boolean) => {
      if (!described) return selected && currentQuestion.multiple ? <Check aria-hidden="true" className="size-3 shrink-0" /> : null;
      return (
        <span aria-hidden="true" className={`mt-0.5 grid size-4 shrink-0 place-items-center border ${currentQuestion.multiple ? "rounded-[4px]" : "rounded-full"} ${selected ? "border-foreground bg-foreground text-background" : "border-foreground/35"}`}>
          {selected && (currentQuestion.multiple ? <Check className="size-3" /> : <span className="size-1.5 rounded-full bg-background" />)}
        </span>
      );
    };
    const pick = (label: string, idx: number) => {
      if (props.busy) return;
      dispatch({ type: "setFocusedOptionIndex", value: idx });
      if (currentQuestion.multiple) {
        dispatch({ type: "toggleMultipleOption", option: label });
        return;
      }
      dispatch({ type: "selectOption", option: label });
      if (customAnswerEnabled) {
        dispatch({ type: "setCustomAnswerActive", value: false });
        dispatch({ type: "setCustomInput", value: "" });
      }
    };
    const pickOther = (focusInput: boolean) => {
      if (props.busy) return;
      focusCustomInput.current = focusInput;
      if (!currentQuestion.multiple) dispatch({ type: "selectOption", option: "" });
      dispatch({ type: "setCustomAnswerActive", value: true });
    };
    const threadCanProceed =
      (customAnswerEnabled && state.customInput.trim().length > 0) || selection.length > 0;
    const submitThread = () => {
      if (!threadCanProceed || props.busy) return;
      commitAnswer(state.currentIndex, draftAnswer());
    };
    return (
      <section
        className="my-2 flex w-full min-w-0 flex-col gap-2 rounded-2xl border border-foreground/15 bg-background px-4 py-2 text-foreground shadow-xs"
        data-question-variant="thread"
        aria-label={currentQuestion.header || t("common.question")}
      >
        <div id={questionTextId} className="text-[15px] font-medium leading-snug wrap-anywhere" data-question-text="">
          {currentQuestion.question}
        </div>
        {textOnly ? null : (
          <div
            className={described ? "-mx-2 -my-1 flex flex-col gap-0.5" : "flex flex-wrap gap-1.5"}
            role={currentQuestion.multiple ? "group" : "radiogroup"}
            aria-labelledby={questionTextId}
            data-question-options=""
            onKeyDown={currentQuestion.multiple ? undefined : (event) => {
              if (props.busy || event.defaultPrevented) return;
              const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1
                : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
              if (!step) return;
              const radios = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="radio"]'));
              const index = radios.findIndex((radio) => radio === event.target);
              if (index === -1) return;
              event.preventDefault();
              const next = (index + step + radios.length) % radios.length;
              radios[next]?.focus();
              const option = options[next];
              if (option) pick(option.label, next);
              else pickOther(false);
            }}
          >
            {options.map((option, idx) => {
              const selected = selection.includes(option.label);
              const description = option.description !== option.label ? option.description : "";
              const recommendation = described && option.label.match(/^(.+?)\s+\((recommended)\)$/i);
              return (
                <button
                  key={`${option.label}:${idx}`}
                  type="button"
                  role={optionRole}
                  aria-checked={selected}
                  tabIndex={currentQuestion.multiple ? undefined : idx === tabStop ? 0 : -1}
                  disabled={props.busy}
                  onClick={(event) => {
                    if (props.inlineFlow && event.detail > 1) return;
                    if (props.inlineFlow && !currentQuestion.multiple && !isLastQuestion && !props.busy) {
                      commitAnswer(state.currentIndex, [option.label]);
                      props.inlineFlow.onUsed();
                      return;
                    }
                    pick(option.label, idx);
                  }}
                  className={choiceClass}
                >
                  {indicator(selected)}
                  <span className="min-w-0 wrap-anywhere">
                    <span className={described ? "font-medium" : undefined} data-option-label="">{recommendation ? recommendation[1] : option.label}</span>
                    {recommendation && <>{" "}<span className="ms-1 text-xs font-medium text-green-11">({recommendation[2]})</span></>}
                    {description ? <>{" "}<span className="block text-xs leading-4 text-muted-foreground" data-option-description="">{description}</span></> : null}
                  </span>
                </button>
              );
            })}
            {customAnswerEnabled ? (
              <button
                type="button"
                role={optionRole}
                aria-checked={otherSelected}
                tabIndex={currentQuestion.multiple ? undefined : otherSelected ? 0 : -1}
                disabled={props.busy}
                onClick={() => pickOther(true)}
                className={choiceClass}
              >
                {indicator(otherSelected)}
                <span className="wrap-anywhere">{t("question_modal.something_else")}</span>
              </button>
            ) : null}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 border-t border-foreground/10 pt-2" data-question-actions="">
          {customAnswerVisible ? (
            <Input
              ref={(input) => {
                if (!input || !focusCustomInput.current) return;
                focusCustomInput.current = false;
                input.focus();
              }}
              type="text"
              aria-labelledby={questionTextId}
              value={state.customInput}
              disabled={props.busy}
              onChange={(event) => dispatch({ type: "setCustomInput", value: event.currentTarget.value })}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229) return;
                event.stopPropagation();
                submitThread();
              }}
              placeholder={t("question_modal.custom_answer_placeholder")}
              className="h-8 min-w-0 basis-full text-sm"
            />
          ) : null}
          {backButton}
          {props.questions.length > 1 ? (
            <span className="text-xs text-muted-foreground">{counter}</span>
          ) : null}
          <div className="ms-auto flex items-center gap-2">
            {props.onDismiss ? (
              <Button variant="ghost" size="sm" className="text-muted-foreground" disabled={props.busy} title={t("question_modal.dismiss_hint")} onClick={skip}>
                {t("question_modal.skip")}
              </Button>
            ) : null}
            <Button size="sm" className="px-4" disabled={!threadCanProceed || props.busy} onClick={submitThread}>
              {isLastQuestion ? t("question_modal.custom_answer_send") : t("common.next")}
            </Button>
          </div>
        </div>
      </section>
    );
  }

  const body = (
      <div className={QUESTION_OPTIONS_SCROLL_IN_WINDOW_SHARE} data-question-body="">
        {options.length > 0 ? (
          <div className="space-y-2">
            {options.map((opt, idx) => {
              const isSelected = state.currentSelection.includes(opt.label);
              const isFocused = state.focusedOptionIndex === idx;
              return (
                <button
                  key={`${opt.label}:${idx}`}
                  type="button"
                  disabled={props.busy}
                  aria-pressed={isSelected}
                  className={`flex w-full items-start justify-between gap-3 rounded-xl border px-3 py-2.5 text-left text-sm transition-all duration-200 disabled:cursor-not-allowed disabled:opacity-60
                        ${
                          isSelected
                            ? "bg-blue-9/10 border-blue-9/30 text-gray-12 shadow-sm"
                            : "bg-gray-1 border-gray-6 hover:border-gray-8 text-gray-11 hover:text-gray-12 hover:bg-gray-3"
                        }
                        ${isFocused ? "ring-2 ring-blue-9/20 border-blue-9/40 bg-gray-3" : ""}
                      `}
                  onClick={() => {
                    dispatch({ type: "setFocusedOptionIndex", value: idx });
                    toggleOption(opt.label);
                  }}
                >
                  <span className="min-w-0">
                    <span className="block font-medium text-gray-12">{opt.label}</span>
                    {opt.description && opt.description !== opt.label ? (
                      <span className="mt-1 block text-xs leading-5 text-gray-11">{opt.description}</span>
                    ) : null}
                  </span>
                  {isSelected ? (
                    <div className="size-5 rounded-full bg-blue-9 flex items-center justify-center shadow-sm">
                      <Check size={12} className="text-white" strokeWidth={3} />
                    </div>
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}

        {customAnswerEnabled ? (
          <div className={textOnly ? undefined : "border-t border-dls-border pt-3"}>
            {textOnly ? null : (
              <PublicPart path="session.question.customAnswerHelp" value={{ label: t("question_modal.custom_answer_label") }}>
                {({ label }) => (
                  <label className="block text-xs font-semibold text-dls-secondary mb-2 uppercase tracking-wide">
                    {label}
                  </label>
                )}
              </PublicPart>
            )}
            <div className="flex items-center gap-2">
              <input
                type="text"
                aria-label={textOnly ? currentQuestion.question : undefined}
                value={state.customInput}
                onFocus={() => dispatch({ type: "setCustomAnswerActive", value: true })}
                onClick={() => dispatch({ type: "setCustomAnswerActive", value: true })}
                onChange={(event) =>
                  dispatch({
                    type: "setCustomInput",
                    value: event.currentTarget.value,
                  })
                }
                className="w-full px-4 py-3 rounded-xl bg-dls-surface border border-dls-border focus:border-dls-accent focus:ring-4 focus:ring-[rgba(var(--dls-accent-rgb),0.2)] focus:outline-none text-sm text-dls-text placeholder:text-dls-secondary transition-shadow"
                placeholder={t("question_modal.custom_answer_placeholder")}
                disabled={props.busy}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    if (event.nativeEvent.isComposing || event.keyCode === 229)
                      return;
                    event.stopPropagation();
                    handleNext();
                  }
                }}
              />
              {customAnswerVisible ? (
                <Button
                  onClick={handleNext}
                  disabled={!state.customInput.trim() || props.busy}
                >
                  {t("question_modal.custom_answer_send")}
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}

        <div className="flex items-center justify-between gap-3">
          <div className="text-xs text-dls-secondary flex items-center gap-2">
            {props.busy ? "Submitting..." : null}
          </div>

          <div className="flex gap-2">
            {backButton}
            {currentQuestion.multiple ? (
              <Button
                onClick={handleNext}
                disabled={!canProceed || props.busy}
              >
                {isLastQuestion ? t("common.submit") : t("common.next")}
                {!isLastQuestion ? (
                  <ChevronRight data-icon="inline-end" />
                ) : null}
              </Button>
            ) : null}
          </div>
        </div>
      </div>
  );

  const heading = currentQuestion.header || (
    <PublicPart path="session.question.fallbackHeading" value={{ label: t("common.question") }}>
      {({ label }) => label}
    </PublicPart>
  );
  if (props.collapsible) {
    return (
      <Collapsible
        open={!collapsed}
        onOpenChange={(open) => changeCollapsed(!open)}
        className="overflow-hidden border-b border-dls-border bg-transparent"
        data-question-collapsed={collapsed ? "true" : "false"}
      >
        <div className={`px-4 ${collapsed ? "py-2" : "border-b border-dls-border py-3"}`}>
          <div className={`flex gap-2.5 ${collapsed ? "items-center" : "items-start"}`}>
            <div className={`flex size-5 shrink-0 items-center justify-center rounded-full bg-blue-3 text-blue-11 ${collapsed ? "" : "mt-0.5"}`}>
              <HelpCircle size={12} />
            </div>
            {collapsed ? (
              <div className="flex min-w-0 flex-1 items-baseline gap-2">
                <div className="min-w-0 truncate text-sm font-medium leading-5 text-gray-12">{heading}</div>
                <div className="shrink-0 text-xs leading-4 text-gray-10" role="status">
                  {t("question_modal.collapsed_status")}
                </div>
              </div>
            ) : (
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <div className="text-sm font-medium leading-5 text-gray-12">{heading}</div>
                  <div className="text-[11px] font-medium leading-4 text-gray-9">{counter}</div>
                </div>
              </div>
            )}
            <PublicPart path="session.question.disclosure" value={{ Icon: collapsed ? ChevronUp : ChevronDown, expanded: !collapsed }}>
              {({ Icon }) => (
                <CollapsibleTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="sm"
                      className={`shrink-0 text-gray-10 aria-expanded:text-gray-10 aria-expanded:hover:text-foreground ${collapsed ? "-mr-2" : "-mt-1"}`}
                    />
                  }
                  data-question-collapse-toggle=""
                >
                  <Icon data-icon="inline-start" />
                  {collapsed ? t("question_modal.expand") : t("question_modal.collapse")}
                  <span className="text-[11px] font-normal text-gray-9" aria-hidden="true">{questionCollapseChordLabel()}</span>
                </CollapsibleTrigger>
              )}
            </PublicPart>
            {props.onDismiss && !collapsed ? (
              <Button
                variant="ghost"
                size="sm"
                className="-mr-2 -mt-1 shrink-0 text-gray-10"
                disabled={props.busy}
                title={t("question_modal.dismiss_hint")}
                onClick={dismiss}
              >
                <X data-icon="inline-start" />
                {t("question_modal.dismiss")}
              </Button>
            ) : null}
          </div>
          {collapsed ? null : (
            <div className={QUESTION_TEXT_SCROLLS_IN_WINDOW_SHARE} data-question-text="">{currentQuestion.question}</div>
          )}
        </div>
        <CollapsibleContent className={QUESTION_COLLAPSE_PANEL_CLASS}>{body}</CollapsibleContent>
      </Collapsible>
    );
  }

  return (
    <div className="overflow-hidden border-b border-dls-border bg-transparent">
      <div className="border-b border-dls-border px-4 py-3">
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border border-blue-7/30 bg-blue-3/20 text-blue-11">
            <HelpCircle size={12} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <div className="text-sm font-medium leading-5 text-gray-12">{heading}</div>
              <div className="text-[11px] font-medium leading-4 text-gray-9">{counter}</div>
            </div>
          </div>
          {props.onDismiss ? (
            <Button
              variant="ghost"
              size="sm"
              className="-mr-2 -mt-1 shrink-0 text-gray-10"
              disabled={props.busy}
              title={t("question_modal.dismiss_hint")}
              onClick={props.onDismiss}
            >
              <X data-icon="inline-start" />
              {t("question_modal.dismiss")}
            </Button>
          ) : null}
        </div>
        <div className={QUESTION_TEXT_SCROLLS_IN_WINDOW_SHARE} data-question-text="">{currentQuestion.question}</div>
      </div>

      {body}
    </div>
  );
}
