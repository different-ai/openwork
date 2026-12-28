import { useRef } from "react"
import { ModuleChanges } from "./changes"

import type { ModulePermission, ModuleTarget, ModuleView } from "@openwork/types/modules"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"

const targetNames: Record<ModuleTarget, string> = {
  "composer.button.voice": "the voice button",
  "composer.button.send": "Send",
  "artifacts.search": "the Artifacts search field",
}

const permissionEffects: Record<ModulePermission, string> = {
  "composer.style": "Change how the message composer looks.",
  "composer.read": "Read your draft when you run an action.",
  "composer.insert": "Insert text into your message draft.",
  "composer.send": "Send messages to your chat.",
  "composer.replace": "Replace the message composer or one of its controls.",
  "composer.rewrite": "Read only the selected text and propose an edit. You review it before replacing the selection.",
  "speech.local": "When you dictate, send up to 30 seconds of audio to a transcription service on this computer.",
  "speech.correct": "Send the transcript to the approved correction service. This may use your organization’s paid allowance.",
  "artifacts.style": "Change how your Artifacts are displayed.",
  "library.add": "Add a section to your Library.",
  "library.launch": "Offer links to approved apps that open separately. You’ll see the address before leaving OpenWork.",
  "models.list": "Check which of the listed models you can use.",
  "models.request": "Send input to the listed models.",
  "users.me": "Read your OpenWork profile.",
  "computers.list": "See the computers available to you.",
  "agents.list": "See the agents available to you.",
  "connections.call": "Share input with the listed services and use permitted read-only tools.",
}

type ModuleReviewProps = {
  modules: ModuleView[]
  preview?: "edit" | "revision" | "new"
  prior?: ModuleView
  onAllow: (id: string) => void
  onDismiss: (id: string) => void
}

function ReviewPrompt({ module, onAllow, onDismiss, preview, prior }: Omit<ModuleReviewProps, "modules"> & { module: ModuleView }) {
  const cancel = useRef<HTMLButtonElement>(null)
  const effects = [...new Set(module.permissions)].map((permission) => permissionEffects[permission])
  if (module.actions.some(action => action.kind === "local")) effects.push("Run a program on this device without network or file access.")

  return (
    <AlertDialog open onOpenChange={(open) => { if (!open) onDismiss(module.id) }}>
      <AlertDialogContent
        initialFocus={cancel}
        className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-4 p-4 motion-reduce:animate-none!"
      >
        <AlertDialogHeader className="min-w-0 place-items-start text-left">
          <AlertDialogTitle className="wrap-anywhere">Review <bdi>{module.name}</bdi></AlertDialogTitle>
          <AlertDialogDescription className="wrap-anywhere">
            <bdi>{module.id}</bdi> · Version <bdi>{module.version}</bdi>
            {preview && <span className="mt-1 block">{preview === "edit"
              ? "This local edit replaces the installed module in this window until you discard it or leave the workspace."
              : preview === "revision" ? "This replaces the current local preview after you approve the changes."
              : "This preview is temporary and only applies in this window."}</span>}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div
          role="region"
          aria-label="Module permission details"
          tabIndex={0}
          className="min-w-0 space-y-3 overflow-y-auto wrap-anywhere text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          <div>
            <h3 className="font-medium">Reason from the module</h3>
            <p dir="auto" className="whitespace-pre-wrap text-muted-foreground">{module.reason}</p>
          </div>
          <div>
            <h3 className="font-medium">What this module can do</h3>
            {effects.length > 0 ? (
              <ul className="list-disc space-y-1 ps-5 text-muted-foreground">
                {effects.map((effect) => <li key={effect}>{effect}</li>)}
              </ul>
            ) : <p className="text-muted-foreground">No additional permissions requested.</p>}
          </div>
          {prior && <ModuleChanges prior={prior} proposal={module} />}
          {module.speech && <p>Use the local speech service <bdi>{module.speech.binding}</bdi> for dictation.</p>}
          {module.speech?.correction && <p>After recording, share only the resulting text with <bdi>{module.speech.correction}</bdi> for correction.</p>}
          {module.placements?.length || module.modifications || module.surfaces?.composer?.view ? (
            <div>
              <h3 className="font-medium">Changes to OpenWork</h3>
              {module.surfaces?.composer?.view && <p className="text-muted-foreground">Replace the editor and its controls for plain messages.</p>}
              {module.modifications?.["composer.button.plus"] && <p className="text-muted-foreground">
                {module.modifications["composer.button.plus"] === "hidden" ? "Hide the add menu." : "Open the file picker instead of the add menu."}
              </p>}
              {module.modifications?.["composer.button.voice"] && <p className="text-muted-foreground">Change the dictation button and when it appears.</p>}
              {module.modifications?.["composer.button.send"] && <p className="text-muted-foreground">
                {module.modifications["composer.button.send"].showLabel ? "Show" : "Hide"} the label beside the Send icon.
              </p>}
              {module.modifications?.["artifacts.search"] && <p className="text-muted-foreground">
                Change the Artifacts search hint to “<bdi>{module.modifications["artifacts.search"].placeholder}</bdi>”.
              </p>}
              {module.placements?.map(({ target, position, action }, index) => (
                <p key={index} className="text-muted-foreground">
                  <bdi>{module.actions.find(item => item.id === action)?.title}</bdi>
                  {position === "replace" ? " replaces " : ` appears ${position} `}{targetNames[target]}.
                </p>
              ))}
            </div>
          ) : null}
          {module.actions.length ? (
            <details>
              <summary className="cursor-pointer font-medium">Review actions and local code</summary>
              {module.actions.map(action => <div key={action.id} className="mt-2">
                <bdi>{action.title}</bdi> · {action.kind}
                {action.description && <p dir="auto" className="text-muted-foreground">{action.description}</p>}
                {(action.code || action.text) && <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-2 text-xs">{action.code ?? action.text}</pre>}
              </div>)}
            </details>
          ) : null}
          {module.connections?.length ? (
            <div>
              <h3 className="font-medium">{module.hosting === "remote" ? "Remote worker and connected tools" : "Connected tools"}</h3>
              {module.connections.map(({connectionId, tool}) => <p key={`${connectionId}/${tool}`} className="text-muted-foreground">
                <bdi>{connectionId}</bdi> / <bdi>{tool}</bdi>
              </p>)}
            </div>
          ) : null}
          {module.models?.length ? (
            <div>
              <h3 className="font-medium">Selected model aliases</h3>
              <p className="text-muted-foreground">{module.models.join(", ")}</p>
            </div>
          ) : null}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel ref={cancel} type="button" size="sm">Not now</AlertDialogCancel>
          <AlertDialogAction type="button" size="sm" onClick={() => onAllow(module.id)}>
            Allow module
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function ModuleReview({ modules, onAllow, onDismiss, preview, prior }: ModuleReviewProps) {
  const module = modules[0]
  if (!module) return null

  return <ReviewPrompt key={`${module.id}:${module.version}`} module={module} preview={preview} prior={prior} onAllow={onAllow} onDismiss={onDismiss} />
}
