import { createContext } from "react"

export const UnassignedPromptContext = createContext<{ text: string } | null>(null)
