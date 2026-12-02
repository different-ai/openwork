"use client"

import { useEffect, useRef, useState } from "react"
import { browserSpeechConstructor, createBrowserDictation, type BrowserSpeechConstructor } from "./browser-dictation"
import { dictationMeterSamples } from "./dictation-waveform"

export type NativeDictationResult = { ok: true } | { ok: false; reason: "unavailable" | "not_focused" | "failed" }
export type DictationPlatform = "macos" | "windows" | "mobile" | "unsupported"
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
export function useNativeDictation(options: {
  enabled: boolean
  scope?: string
  text: string
  onText(text: string, options?: { provisional: true }): void
  selection(): { start: number; end: number }
  focusInput(): void
  startNative?: (signal: AbortSignal) => Promise<NativeDictationResult>
  recognition?: BrowserSpeechConstructor
  recognitionTitle?: string
  local?: boolean
}) {
  const [platform, setPlatform] = useState<DictationPlatform>("unsupported")
  const [state, setState] = useState<"starting" | "listening" | "stopping" | "idle">("idle")
  const [nativeMode, setNativeMode] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [meter] = useState(createMeter)
  const [installingModel, setInstallingModel] = useState(false)
  const [modelDownloadProgress, setModelDownloadProgress] = useState<number | null>(null)
  const session = useRef<ReturnType<typeof createBrowserDictation> | null>(null)
  const request = useRef<AbortController | null>(null)
  const generation = useRef(0)
  const publishedDrafts = useRef(new Set<string>())
  const acknowledgedDraft = useRef<string | null>(null)
  const takeScope = useRef<string | undefined>(undefined)
  function resetTakeDraft() {
    publishedDrafts.current.clear()
    acknowledgedDraft.current = null
    takeScope.current = undefined
  }
  const currentOptions = useRef(options)
  currentOptions.current = options
  const Constructor = options.recognition ?? browserSpeechConstructor()
  const nativeCapable = Boolean(options.startNative && (platform === "macos" || platform === "windows"))
  const native = !options.recognition && nativeCapable
  const available = native || Boolean(Constructor)
  useEffect(() => { setPlatform(dictationPlatform(navigator.userAgent, navigator.maxTouchPoints)) }, [])
  useEffect(() => {
    setState("idle"); setNativeMode(false); setError(null); meter.reset(); setInstallingModel(false); setModelDownloadProgress(null)
    return () => {
      generation.current++
      resetTakeDraft()
      request.current?.abort(); request.current = null
      session.current?.cancel(); session.current = null
    }
  }, [options.enabled, options.scope])
  function commit() {
    generation.current++
    resetTakeDraft()
    request.current?.abort(); request.current = null
    const text = session.current?.commit() ?? currentOptions.current.text
    session.current = null
    setState("idle"); setNativeMode(false)
    return text
  }
  function cancel() {
    generation.current++
    resetTakeDraft()
    request.current?.abort(); request.current = null
    session.current?.cancel(); session.current = null
    setState("idle"); setNativeMode(false); meter.reset(); setInstallingModel(false); setModelDownloadProgress(null)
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
  async function toggle() {
    if (!options.enabled || request.current || state === "starting" || state === "stopping") return
    if (session.current) { if (state === "listening") session.current.stop(); return }
    options.focusInput()
    setError(null)
    meter.reset()
    setInstallingModel(false)
    setModelDownloadProgress(null)
    if (native) return launchNative()
    const Speech = options.recognition ?? browserSpeechConstructor()
    if (!Speech) return
    const id = ++generation.current
    const scope = options.scope
    const ownsTake = () => id === generation.current && scope === currentOptions.current.scope && currentOptions.current.enabled
    publishedDrafts.current.clear()
    acknowledgedDraft.current = options.text
    takeScope.current = scope
    const fallback = Boolean(options.recognition) && nativeCapable && !options.local
    let listened = false
    let failed: string | null = null
    const owner = createBrowserDictation({
      recognition: new Speech(), text: options.text, selection: options.selection(),
      language: options.recognition ? navigator.language || "en-US" : document.documentElement.lang || navigator.language || "en-US",
      finalizationTimeoutMs: options.local ? 6000 : undefined,
      resultFrames: options.local && typeof window.requestAnimationFrame === "function"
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
        setState(next)
        if (next !== "starting") setInstallingModel(false)
        if (next !== "idle") return
        setModelDownloadProgress(null)
        session.current = null
        resetTakeDraft()
        if (failed !== null) void launchNative(failed)
      },
      onError: (message, code) => {
        if (!ownsTake()) return
        if (fallback && !listened) failed = message
        else setError(options.local && !listened && code !== "model-unavailable"
          ? "Local dictation couldn’t start. Check microphone and Speech Recognition permissions and your system language."
          : message)
      },
    })
    session.current = owner
    owner.start()
  }
  async function launchNative(reason?: string) {
    const start = currentOptions.current.startNative
    if (!start) return
    const id = ++generation.current
    const controller = new AbortController()
    request.current = controller
    setState("starting")
    try {
      const result = await start(controller.signal)
      if (id !== generation.current) return
      setNativeMode(result.ok)
      if (!result.ok) setError(reason ?? (platform === "windows" ? "Press Windows + H to dictate." : "Enable Dictation in System Settings › Keyboard."))
    } catch { if (id === generation.current) setError(reason ?? "Couldn’t open system dictation. Use your keyboard’s Dictation shortcut.") }
    finally { if (id === generation.current) { request.current = null; setState("idle") } }
  }
  return {
    available, error, nativeMode, state, meter, installingModel, modelDownloadProgress,
    local: Boolean(options.local),
    localRecording: Boolean(options.local && !nativeMode && state !== "idle"),
    active: options.enabled && (state !== "idle" || nativeMode),
    busy: state === "starting" || state === "stopping",
    toggle, commit, cancel, discard, finish,
    edit(text: string) {
      if (session.current && text !== session.current.text()) cancel()
      currentOptions.current.onText(text)
    },
    title: error ?? (native ? "Dictate message with system dictation" : options.recognition
      ? state === "listening" ? "Stop dictation" : options.recognitionTitle ?? "Dictate message"
      : available
      ? state === "listening" ? "Stop dictation" : "Dictate message · Your browser handles speech recognition"
      : platform === "windows" ? "Use Windows + H to dictate" : platform === "macos" ? "Use your keyboard’s Dictation shortcut" : "Speech recognition isn’t available in this browser"),
  }
}
