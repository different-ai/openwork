"use client"

import { PublicPart } from "@openwork/ui/modules"
import {
  DescriptiveButton,
  DescriptiveButtonContent,
  DescriptiveButtonDescription,
  DescriptiveButtonIcon,
  DescriptiveButtonTitle,
} from "@/components/descriptive-button"
import { useMessageList } from "@/components/chat/message-list-provider"
import { cn } from "@/lib/utils"
import { useOrgRestrictions } from "@/react-app/domains/cloud/desktop-config-provider"
import { BoltIcon, CubeIcon, DocumentChartBarIcon, GlobeAltIcon, SparklesIcon } from "@heroicons/react/24/solid"

const CSV_PROMPT =
  "Create a sample CSV file with 20 rows of fake customer data (name, email, company, revenue). Then show me a summary of the data."

const BROWSER_PROMPT =
  "Open craigslist.org in the browser and search for couches for sale. Show me the top 5 results with prices."

const ORGANIZATION_PROMPT_TITLES = ["Organization prompt 1", "Organization prompt 2", "Organization prompt 3"]

export function resolveOrganizationPromptCardContent(input: {
  prompt: string
  description?: string
  index: number
}) {
  const title = input.description?.trim()
  return {
    title: title || ORGANIZATION_PROMPT_TITLES[input.index] || "Organization prompt",
    description: input.prompt,
    selectionPrompt: input.prompt,
  }
}

interface TaskSuggestionsProps {
  className?: string
}

export function TaskSuggestions({ className }: TaskSuggestionsProps) {
  const { displaySuggestions, providerConnectedCount, dispatchAction, setPrompt } = useMessageList()
  const orgRestrictions = useOrgRestrictions()
  const organizationPrompts = orgRestrictions.onboardingPrompts
  const organizationPromptDescriptions = orgRestrictions.onboardingPromptDescriptions

  if (!displaySuggestions) {
    return null
  }

  const noProviders = providerConnectedCount === 0
  const hasOrganizationPrompts = organizationPrompts !== undefined
  const greeting = noProviders
    ? "Connect a model provider to get started:"
    : hasOrganizationPrompts
      ? "Try one of your organization's prompts:"
      : "Try one of these:"

  return (
    <div className={cn("@container flex flex-col gap-4 pt-1", className)}>
      <PublicPart path="session.newTask.greeting" value={{ label: greeting }}>
        {({ label }) => <p className="text-muted-foreground font-medium select-none">{label}</p>}
      </PublicPart>
      <div className="grid min-w-0 gap-2 @lg:grid-cols-2 @2xl:grid-cols-3">
        {noProviders ? (
          <PublicPart path="session.newTask.models.connect" value={{ label: "Connect a model provider", Icon: BoltIcon }}>
            {({ label, Icon }) => (
              <DescriptiveButton
                orientation="vertical"
                className="border-blue-7/50 bg-blue-2/30 hover:bg-blue-3/40 @lg:col-span-2 @2xl:col-span-3"
                onClick={() => dispatchAction({ target: "settings", action: "open", section: "providers" })}
              >
                <DescriptiveButtonIcon>
                  <Icon className="size-6 text-blue-10" aria-hidden />
                </DescriptiveButtonIcon>
                <DescriptiveButtonContent>
                  <DescriptiveButtonTitle>{label}</DescriptiveButtonTitle>
                  <DescriptiveButtonDescription>
                    Add an API key for Anthropic, OpenAI, Google, or others
                  </DescriptiveButtonDescription>
                </DescriptiveButtonContent>
              </DescriptiveButton>
            )}
          </PublicPart>
        ) : null}

        <PublicPart path="session.newTask.starters" value={{ count: organizationPrompts?.length ?? 3, source: hasOrganizationPrompts ? "organization" : "default" }}>
          {hasOrganizationPrompts ? (
            organizationPrompts.map((prompt, index) => {
              const card = resolveOrganizationPromptCardContent({
                prompt,
                description: organizationPromptDescriptions?.[index],
                index,
              })
              return (
                <PublicPart key={`${index}-${prompt}`} path="session.newTask.starters.custom" value={{ source: "organization", disabled: false }}>
                  <DescriptiveButton orientation="vertical" onClick={() => setPrompt(card.selectionPrompt)}>
                    <DescriptiveButtonIcon>
                      <SparklesIcon className="size-6 text-purple-10" aria-hidden />
                    </DescriptiveButtonIcon>
                    <DescriptiveButtonContent>
                      <DescriptiveButtonTitle>{card.title}</DescriptiveButtonTitle>
                      <DescriptiveButtonDescription>{card.description}</DescriptiveButtonDescription>
                    </DescriptiveButtonContent>
                  </DescriptiveButton>
                </PublicPart>
              )
            })
          ) : (
            <>
              <PublicPart path="session.newTask.starters.prompt" value={{ kind: "spreadsheet", label: "Edit a CSV", invoke: () => setPrompt(CSV_PROMPT) }}>
                {({ label, invoke }) => (
                  <DescriptiveButton orientation="vertical" onClick={invoke}>
                    <DescriptiveButtonIcon>
                      <DocumentChartBarIcon className="size-6 text-green-10" aria-hidden />
                    </DescriptiveButtonIcon>
                    <DescriptiveButtonContent>
                      <DescriptiveButtonTitle>{label}</DescriptiveButtonTitle>
                      <DescriptiveButtonDescription>Create a sample spreadsheet</DescriptiveButtonDescription>
                    </DescriptiveButtonContent>
                  </DescriptiveButton>
                )}
              </PublicPart>
              <PublicPart path="session.newTask.starters.prompt" value={{ kind: "browser", label: "Browse the web", invoke: () => setPrompt(BROWSER_PROMPT) }}>
                {({ label, invoke }) => (
                  <DescriptiveButton orientation="vertical" onClick={invoke}>
                    <DescriptiveButtonIcon>
                      <GlobeAltIcon className="size-6 text-blue-10" aria-hidden />
                    </DescriptiveButtonIcon>
                    <DescriptiveButtonContent>
                      <DescriptiveButtonTitle>{label}</DescriptiveButtonTitle>
                      <DescriptiveButtonDescription>Search Craigslist for couches</DescriptiveButtonDescription>
                    </DescriptiveButtonContent>
                  </DescriptiveButton>
                )}
              </PublicPart>
              <PublicPart path="session.newTask.starters.library" value={{
                kind: "connection",
                label: "Connect an extension",
                Icon: CubeIcon,
                invoke: () => dispatchAction({ target: "settings", action: "open", section: "mcps" }),
              }}>
                {({ label, Icon, invoke }) => (
                  <DescriptiveButton orientation="vertical" onClick={invoke}>
                    <DescriptiveButtonIcon>
                      <Icon className="size-6 text-amber-10" aria-hidden />
                    </DescriptiveButtonIcon>
                    <DescriptiveButtonContent>
                      <DescriptiveButtonTitle>{label}</DescriptiveButtonTitle>
                      <DescriptiveButtonDescription>Add MCPs and integrations</DescriptiveButtonDescription>
                    </DescriptiveButtonContent>
                  </DescriptiveButton>
                )}
              </PublicPart>
            </>
          )}
        </PublicPart>
      </div>
    </div>
  )
}
