"use client"

import { PublicPart } from "@openwork/ui/modules"
import { Search } from "lucide-react"
import {
  ChainOfThought,
  ChainOfThoughtContent,
  ChainOfThoughtStep,
  ChainOfThoughtTrigger,
} from "@/components/ui/chain-of-thought"
import {
  Source,
  SourceContent,
  SourceTrigger,
} from "@/components/ui/source"
import type { WebSearchToolPart } from "@/lib/build-in-tools"
import { Tool } from "@/components/ui/tool"
import { parseWebSearchResults } from "@/lib/websearch-results"

interface WebsearchToolProps {
  part: WebSearchToolPart
}

export function WebsearchTool({ part }: WebsearchToolProps) {
  if (part.state === "output-error") {
    return <Tool toolPart={part} />
  }

  if (part.state !== "output-available") {
    return <Tool toolPart={part} />
  }

  const results = parseWebSearchResults(part.output)

  return (
    <ChainOfThought>
      <ChainOfThoughtStep>
        <ChainOfThoughtTrigger leftIcon={
          <PublicPart path="tools.webSearch.indicator" value={{ Icon: Search }}>
            {({ Icon }) => <Icon className="size-4" />}
          </PublicPart>
        }>
          {results.length > 0 ? `Searching for "${part.input.query}"` : (
            <PublicPart path="tools.webSearch.empty" value={{ label: "Web search (No results)" }}>
              {({ label }) => label}
            </PublicPart>
          )}
        </ChainOfThoughtTrigger>
        <ChainOfThoughtContent>
          <PublicPart path="tools.webSearch.sources" value={{ count: results.length }}>
            <div className="flex flex-wrap items-center gap-2">
              {results.map((result) => (
                <Source href={result.url} key={result.url}>
                  <SourceTrigger showFavicon />
                  <SourceContent
                    title={result.title}
                    description={result.description}
                  />
                </Source>
              ))}
            </div>
          </PublicPart>
        </ChainOfThoughtContent>
      </ChainOfThoughtStep>
    </ChainOfThought>
  )
}
