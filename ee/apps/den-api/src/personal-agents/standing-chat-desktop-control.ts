import type { createHeadlessRunnerClient } from "@openwork-ee/headless-protocol"
import type { PersonalAgentDesktopViewerRequest, PersonalAgentDesktopViewerResponse } from "@openwork/types/den/personal-agents"

type RunnerClient = ReturnType<typeof createHeadlessRunnerClient>
export type StandingChatDesktopRunner = Pick<RunnerClient, "desktopViewer" | "desktopAction" | "readSession">

export const HAND_BACK_TIMEOUT_MS = 15_000

export function viewerStopsTurn(input: Pick<PersonalAgentDesktopViewerRequest, "control" | "takeover">) {
  return input.control === true && input.takeover === true
}

const autoRebuilds = new Map<string, Promise<{ ok: boolean; error: string }>>()

export async function openStandingChatDesktopSession(
  client: StandingChatDesktopRunner,
  session: string,
  owner: string,
  input: PersonalAgentDesktopViewerRequest & { origin: string },
): Promise<{ ok: true; data: PersonalAgentDesktopViewerResponse } | { ok: false; error: string }> {
  const existing = await client.readSession(session, { turns: 1, limit: 1, outputs: "none", expectedOwner: owner }).catch(() => null)
  const canRebuild = !existing?.ok || existing.value.status !== "busy"
  const rebuildOutdated = () => {
    let rebuilding = autoRebuilds.get(session)
    if (!rebuilding) {
      rebuilding = client.desktopAction(session, "rebuild").finally(() => autoRebuilds.delete(session))
      autoRebuilds.set(session, rebuilding)
    }
    return rebuilding
  }
  const open = () => client.desktopViewer(session, { view: input.view, control: input.control, origin: input.origin })
  let result = await open()
  if (!result.ok && result.error === "desktop_unavailable") {
    await new Promise((resolve) => setTimeout(resolve, 500))
    result = await open()
  }
  if (input.wake && result.ok && result.value.state === "paused") {
    let resumed = await client.desktopAction(session, "resume")
    if (!resumed.ok && resumed.error === "desktop_outdated" && canRebuild) resumed = await rebuildOutdated()
    if (!resumed.ok) return { ok: false, error: resumed.error }
    result = await open()
  }
  if (!result.ok && result.error === "desktop_outdated" && canRebuild) {
    const rebuilt = await rebuildOutdated()
    if (!rebuilt.ok) return { ok: false, error: rebuilt.error }
    result = await open()
  }
  if (!result.ok) return { ok: false, error: result.error }
  return { ok: true, data: result.value }
}

export async function handBackStandingChatDesktop(
  client: Pick<StandingChatDesktopRunner, "desktopAction">,
  session: string,
  timeoutMs = HAND_BACK_TIMEOUT_MS,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const continued = client.desktopAction(session, "continue").then((result) => result.ok, () => false)
  const timedOut = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs) })
  try {
    return await Promise.race([continued, timedOut])
  } finally {
    clearTimeout(timer)
  }
}
