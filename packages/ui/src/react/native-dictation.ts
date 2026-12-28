"use client"

import { useEffect, useRef, useState } from "react"
import { browserSpeechConstructor, createBrowserDictation, type BrowserSpeechConstructor } from "./browser-dictation"
import { dictationMeterSamples } from "./dictation-waveform"

export type NativeDictationResult = { ok: true } | { ok: false; reason: "unavailable" | "not_focused" | "failed" }
export type DictationPlatform = "macos" | "windows" | "mobile" | "unsupported"
type DictationTakeOwner = { kind: "toggle" } | { kind: "hold"; holdId: number }
type SpeechOptions = {
  recognition?: BrowserSpeechConstructor
  recognitionOnly?: boolean
  reviewClip?: boolean
}
function managedSpeech(options: SpeechOptions) {
  return options.recognition ?? (options.recognitionOnly ? undefined : browserSpeechConstructor())
}
function selectedSpeech(options: SpeechOptions) {
  return options.recognitionOnly ? options.recognition ?? null : undefined
}
function createMeter() {
  let levels: number[] = []
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => levels,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    reset() { levels = []; listeners.forEach(listener => listener()) },
    push(level: number) { levels = [...levels.slice(1 - dictationMeterSamples), level]; listeners.forEach(listener => listener()) },
  }
}
export function dictationPlatform(userAgent: string, touchPoints = 0): DictationPlatform {
  if (/iPhone|iPad|iPod|Android/i.test(userAgent) || (/Macintosh/i.test(userAgent) && touchPoints > 1)) return "mobile"
  if (/Macintosh|Mac OS X/i.test(userAgent)) return "macos"
  if (/Windows/i.test(userAgent)) return "windows"
  return "unsupported"
}
export function useNativeDictation(options: SpeechOptions & {
  enabled: boolean
  scope?: string
  text: string
  onText(text: string, options?: { provisional: true }): void
  selection(): { start: number; end: number }
  focusInput(): void
  startNative?: (signal: AbortSignal) => Promise<NativeDictationResult>
  recognitionTitle?: string
  local?: boolean
}) {
  const [platform, setPlatform] = useState<DictationPlatform>("unsupported")
  const [state, setState] = useState<"starting" | "listening" | "stopping" | "idle">("idle")
  const [holdActive, setHoldActive] = useState(false)
  const [nativeMode, setNativeMode] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [meter] = useState(createMeter)
  const [installingModel, setInstallingModel] = useState(false)
  const [modelDownloadProgress, setModelDownloadProgress] = useState<number | null>(null)
  const stateRef = useRef<"starting" | "listening" | "stopping" | "idle">("idle")
  const ownerRef = useRef<DictationTakeOwner | null>(null)
  const session = useRef<ReturnType<typeof createBrowserDictation> | null>(null)
  const request = useRef<AbortController | null>(null)
  const generation = useRef(0)
  const publishedDrafts = useRef(new Set<string>())
  const acknowledgedDraft = useRef<string | null>(null)
  const takeScope = useRef<string | undefined>(undefined)
  function clearOwner() {
    ownerRef.current = null
    setHoldActive(false)
  }
  function updateState(next: "starting" | "listening" | "stopping" | "idle") {
    stateRef.current = next
    setState(next)
  }
  function resetTakeDraft() {
    publishedDrafts.current.clear()
    acknowledgedDraft.current = null
    takeScope.current = undefined
  }
  const currentOptions = useRef(options)
  currentOptions.current = options
  const selection = selectedSpeech(options)
  const managedAvailable = Boolean(managedSpeech(options))
  const nativeCapable = Boolean(!options.recognitionOnly && options.startNative && (platform === "macos" || platform === "windows"))
  const native = !options.recognition && nativeCapable
  const available = native || managedAvailable
  useEffect(() => { setPlatform(dictationPlatform(navigator.userAgent, navigator.maxTouchPoints)) }, [])
  useEffect(() => {
    clearOwner()
    updateState("idle"); setNativeMode(false); setError(null); meter.reset(); setInstallingModel(false); setModelDownloadProgress(null)
    return () => {
      generation.current++
      resetTakeDraft()
      clearOwner()
      stateRef.current = "idle"
      request.current?.abort(); request.current = null
      session.current?.cancel(); session.current = null
    }
  }, [options.enabled, options.scope, selection])
  function commit() {
    generation.current++
    resetTakeDraft()
    clearOwner()
    request.current?.abort(); request.current = null
    const text = session.current?.commit() ?? currentOptions.current.text
    session.current = null
    updateState("idle"); setNativeMode(false)
    return text
  }
  function cancel() {
    generation.current++
    resetTakeDraft()
    clearOwner()
    request.current?.abort(); request.current = null
    session.current?.cancel(); session.current = null
    updateState("idle"); setNativeMode(false); meter.reset(); setInstallingModel(false); setModelDownloadProgress(null)
  }
  function discard() {
    const take = session.current
    const { text, onText, scope, enabled } = currentOptions.current
    const restore = take && enabled && takeScope.current === scope
      && (text === take.text() || text === acknowledgedDraft.current || publishedDrafts.current.has(text))
      && (take.initialText !== text || take.initialText !== take.text())
    cancel()
    if (restore) onText(take.initialText)
  }
  async function finish() {
    const id = generation.current
    const scope = currentOptions.current.scope
    const text = await session.current?.finish()
    return id === generation.current && scope === currentOptions.current.scope && currentOptions.current.enabled
      && selection === selectedSpeech(currentOptions.current)
      ? text ?? null : null
  }
  useEffect(() => {
    if (!session.current) return
    if (publishedDrafts.current.delete(options.text) || options.text === session.current.text()) {
      acknowledgedDraft.current = options.text
      if (options.text === session.current.text()) publishedDrafts.current.clear()
    } else if (options.text !== acknowledgedDraft.current) cancel()
  }, [options.text])
  useEffect(() => {
    const hidden = () => { if (document.visibilityState === "hidden" && session.current) cancel() }
    document.addEventListener("visibilitychange", hidden)
    return () => document.removeEventListener("visibilitychange", hidden)
  }, [])
  function startManaged(Speech: BrowserSpeechConstructor, opts: typeof options, allowFallback: boolean) {
    opts.focusInput()
    setError(null)
    meter.reset()
    setInstallingModel(false)
    setModelDownloadProgress(null)
    const id = ++generation.current
    const scope = opts.scope
    const ownsTake = () => id === generation.current && scope === currentOptions.current.scope && currentOptions.current.enabled
      && selection === selectedSpeech(currentOptions.current)
    publishedDrafts.current.clear()
    acknowledgedDraft.current = opts.text
    takeScope.current = scope
    const fallback = allowFallback && Boolean(opts.recognition) && nativeCapable && !opts.local
    let listened = false
    let failed: string | null = null
    const owner = createBrowserDictation({
      recognition: new Speech(), text: opts.text, selection: opts.selection(),
      language: opts.recognition ? navigator.language || "en-US" : document.documentElement.lang || navigator.language || "en-US",
      finalizationTimeoutMs: opts.reviewClip ? 65_000 : opts.local ? 6000 : undefined,
      resultFrames: opts.local && typeof window.requestAnimationFrame === "function"
        && !window.matchMedia("(prefers-reduced-motion: reduce)").matches ? {
          request: callback => window.requestAnimationFrame(callback),
          cancel: frame => window.cancelAnimationFrame(frame),
          now: () => performance.now(),
        } : undefined,
      onLevel: level => { if (ownsTake()) meter.push(level) },
      onStatus: (_status, progress) => {
        if (!ownsTake() || listened) return
        setInstallingModel(progress !== 1)
        setModelDownloadProgress(progress ?? null)
      },
      onText: text => {
        if (!ownsTake()) return
        publishedDrafts.current.add(text)
        currentOptions.current.onText(text, { provisional: true })
      },
      onState: next => {
        if (!ownsTake()) return
        if (next === "listening") listened = true
        updateState(next)
        if (next !== "starting") setInstallingModel(false)
        if (next === "starting" || next === "listening") {
          setHoldActive(ownerRef.current?.kind === "hold")
        } else {
          setHoldActive(false)
        }
        if (next !== "idle") return
        clearOwner()
        setModelDownloadProgress(null)
        session.current = null
        resetTakeDraft()
        if (failed !== null) void launchNative(failed)
      },
      onError: (message, code) => {
        if (!ownsTake()) return
        if (fallback && !listened) failed = message
        else setError(opts.local && !listened && code !== "model-unavailable"
          ? "Local dictation couldn’t start. Check microphone and Speech Recognition permissions and your system language."
          : message)
      },
    })
    session.current = owner
    owner.start()
  }
  function startHold(holdId: number): boolean {
    const opts = currentOptions.current
    const Speech = managedSpeech(opts)
    if (!opts.enabled || !Speech || session.current || request.current || stateRef.current !== "idle") return false
    ownerRef.current = { kind: "hold", holdId }
    setHoldActive(true)
    startManaged(Speech, opts, false)
    return session.current !== null
  }
  function endHold(holdId: number) {
    if (ownerRef.current?.kind !== "hold" || ownerRef.current.holdId !== holdId) return
    clearOwner()
    if (stateRef.current === "starting") cancel()
    else if (stateRef.current === "listening") session.current?.stop()
  }
  function cancelHold(holdId: number) {
    if (ownerRef.current?.kind !== "hold" || ownerRef.current.holdId !== holdId) return
    clearOwner()
    cancel()
  }
  async function toggle() {
    if (!options.enabled || request.current || stateRef.current === "starting" || stateRef.current === "stopping") return
    if (session.current) {
      if (stateRef.current === "listening") {
        clearOwner()
        session.current.stop()
      }
      return
    }
    if (native) {
      options.focusInput()
      setError(null)
      meter.reset()
      setInstallingModel(false)
      setModelDownloadProgress(null)
      ownerRef.current = { kind: "toggle" }
      setHoldActive(false)
      return launchNative()
    }
    const Speech = managedSpeech(options)
    if (!Speech) return
    ownerRef.current = { kind: "toggle" }
    setHoldActive(false)
    startManaged(Speech, options, true)
  }
  async function launchNative(reason?: string) {
    const start = currentOptions.current.startNative
    if (!start) return
    const id = ++generation.current
    const controller = new AbortController()
    request.current = controller
    updateState("starting")
    try {
      const result = await start(controller.signal)
      if (id !== generation.current) return
      setNativeMode(result.ok)
      if (!result.ok) setError(reason ?? (platform === "windows" ? "Press Windows + H to dictate." : "Enable Dictation in System Settings › Keyboard."))
    } catch { if (id === generation.current) setError(reason ?? "Couldn’t open system dictation. Use your keyboard’s Dictation shortcut.") }
    finally { if (id === generation.current) { request.current = null; clearOwner(); updateState("idle") } }
  }
  return {
    available, managedAvailable, holdActive, error, nativeMode, state, meter, installingModel, modelDownloadProgress,
    local: Boolean(options.local),
    reviewClip: Boolean(options.reviewClip),
    reviewingClip: Boolean(options.reviewClip && state !== "idle"),
    localRecording: Boolean(options.local && !nativeMode && state !== "idle"),
    active: options.enabled && (state !== "idle" || nativeMode),
    busy: state === "starting" || state === "stopping",
    toggle, startHold, endHold, cancelHold, commit, cancel, discard, finish,
    edit(text: string) {
      if (session.current && text !== session.current.text()) cancel()
      currentOptions.current.onText(text)
    },
    title: error ?? (native ? "Dictate message with system dictation" : options.recognition || options.recognitionOnly
      ? state === "listening" ? "Stop dictation" : options.recognitionTitle ?? "Dictate message"
      : available
      ? state === "listening" ? "Stop dictation" : "Dictate message · Your browser handles speech recognition"
      : platform === "windows" ? "Use Windows + H to dictate" : platform === "macos" ? "Use your keyboard’s Dictation shortcut" : "Speech recognition isn’t available in this browser"),
  }
}
