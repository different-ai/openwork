"use client"

import { useEffect, useRef, useState } from "react"
import { browserSpeechConstructor, createBrowserDictation, type BrowserSpeechConstructor } from "./browser-dictation"
import { dictationMeterSamples } from "./dictation-waveform"

export type NativeDictationResult = { ok: true } | { ok: false; reason: "unavailable" | "not_focused" | "failed" }
export type DictationPlatform = "macos" | "windows" | "mobile" | "unsupported"
type DictationTakeOwner = { kind: "toggle" } | { kind: "hold"; holdId: number }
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
  providerKey?: string
  onActivity?: (active: boolean) => void
  finalizationTimeoutMs?: number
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
  const durationLimit = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  function clearOwner() {
    clearTimeout(durationLimit.current)
    durationLimit.current = undefined
    ownerRef.current = null
    setHoldActive(false)
  }
  function updateState(next: "starting" | "listening" | "stopping" | "idle") {
    if ((stateRef.current === "idle") !== (next === "idle")) currentOptions.current.onActivity?.(next !== "idle")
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
  const mounted = useRef(false)
  function currentControl() {
    const current = currentOptions.current
    return mounted.current && current.enabled && current.scope === options.scope && current.providerKey === options.providerKey
  }
  const Constructor = options.recognition ?? browserSpeechConstructor()
  const managedAvailable = Boolean(Constructor)
  const nativeCapable = Boolean(options.startNative && (platform === "macos" || platform === "windows"))
  const native = !options.recognition && nativeCapable
  const available = native || managedAvailable
  useEffect(() => { setPlatform(dictationPlatform(navigator.userAgent, navigator.maxTouchPoints)) }, [])
  useEffect(() => {
    mounted.current = true
    clearOwner()
    updateState("idle"); setNativeMode(false); setError(null); meter.reset(); setInstallingModel(false); setModelDownloadProgress(null)
    return () => {
      mounted.current = false
      generation.current++
      resetTakeDraft()
      clearOwner()
      if (stateRef.current !== "idle") options.onActivity?.(false)
      stateRef.current = "idle"
      request.current?.abort(); request.current = null
      session.current?.cancel(); session.current = null
    }
  }, [options.enabled, options.scope, options.providerKey])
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
    const { scope, providerKey } = currentOptions.current
    const text = await session.current?.finish()
    return id === generation.current && scope === currentOptions.current.scope && providerKey === currentOptions.current.providerKey && currentOptions.current.enabled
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
  function startManaged(take: DictationTakeOwner, maxSeconds?: number) {
    const opts = currentOptions.current
    const Speech = opts.recognition ?? browserSpeechConstructor()
    if (!Speech) return false
    if (maxSeconds !== undefined && (!Number.isInteger(maxSeconds) || maxSeconds < 1 || maxSeconds > 30)) return false
    let recognition
    try { recognition = new Speech() }
    catch { setError("Couldn’t start dictation. Check microphone access."); return false }
    ownerRef.current = take
    setHoldActive(take.kind === "hold")
    setNativeMode(false)
    opts.focusInput()
    setError(null)
    meter.reset()
    setInstallingModel(false)
    setModelDownloadProgress(null)
    const id = ++generation.current
    const scope = opts.scope
    const ownsTake = () => id === generation.current && scope === currentOptions.current.scope && currentOptions.current.enabled
      && opts.providerKey === currentOptions.current.providerKey
    publishedDrafts.current.clear()
    acknowledgedDraft.current = opts.text
    takeScope.current = scope
    const fallback = maxSeconds === undefined && take.kind === "toggle" && Boolean(opts.recognition) && nativeCapable && !opts.local
    let listened = false
    let failed: string | null = null
    const owner = createBrowserDictation({
      recognition, text: opts.text, selection: opts.selection(),
      language: opts.recognition ? navigator.language || "en-US" : document.documentElement.lang || navigator.language || "en-US",
      finalizationTimeoutMs: opts.finalizationTimeoutMs ?? (opts.local ? 6000 : undefined),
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
        if (next === "listening" && !listened && maxSeconds) {
          durationLimit.current = setTimeout(() => {
            if (ownsTake() && stateRef.current === "listening") session.current?.stop()
          }, maxSeconds * 1000)
        }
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
        else setError(opts.local && !opts.providerKey && !listened && code !== "model-unavailable"
          ? "Local dictation couldn’t start. Check microphone and Speech Recognition permissions and your system language."
          : message)
      },
    })
    session.current = owner
    owner.start()
    return session.current !== null
  }
  function startHold(holdId: number, maxSeconds?: number): boolean {
    if (!currentControl() || session.current || request.current || stateRef.current !== "idle") return false
    return startManaged({ kind: "hold", holdId }, maxSeconds)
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
  async function toggle(maxSeconds?: number) {
    if (!currentControl() || request.current || stateRef.current === "starting" || stateRef.current === "stopping") return
    if (session.current) {
      if (stateRef.current === "listening") {
        clearOwner()
        session.current.stop()
      }
      return
    }
    if (state !== "idle") return
    if (native && maxSeconds === undefined) {
      options.focusInput()
      setError(null)
      meter.reset()
      setInstallingModel(false)
      setModelDownloadProgress(null)
      ownerRef.current = { kind: "toggle" }
      setHoldActive(false)
      return launchNative()
    }
    startManaged({ kind: "toggle" }, maxSeconds)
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
    localRecording: Boolean(options.local && !nativeMode && state !== "idle"),
    active: options.enabled && (state !== "idle" || nativeMode),
    busy: state === "starting" || state === "stopping",
    toggle, startHold, endHold, cancelHold, commit, cancel, discard, finish,
    edit(text: string) {
      if (session.current && text !== session.current.text()) cancel()
      currentOptions.current.onText(text)
    },
    title: error ?? (state === "listening" ? "Stop dictation"
      : native ? "Dictate message with system dictation"
      : options.recognition ? options.recognitionTitle ?? "Dictate message"
      : available ? "Dictate message · Your browser handles speech recognition"
      : platform === "windows" ? "Use Windows + H to dictate" : platform === "macos" ? "Use your keyboard’s Dictation shortcut" : "Speech recognition isn’t available in this browser"),
  }
}
