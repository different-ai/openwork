type Rules = Readonly<Record<string, "allow" | "ask" | "block">>

// Include the agent ID so that copying a tool policy cannot copy posting authority.
// G IDs can denote group DMs. Limit grants to unambiguous channel IDs.
export function agentSlackPostingTools(agentId: string, rules: Rules) {
  return Object.keys(rules).flatMap((name) => {
    const match = /^slack_post:([^:]+):(T[A-Z0-9]{8,}):(C[A-Z0-9]{8,})$/.exec(name)
    if (!match || match[1] !== agentId || name.length > 128) return []
    const [, , team, channel] = match
    return [{ name, title: `Post as OpenWork to ${channel} in Slack workspace ${team}`, write: true }]
  })
}

export function approvedSlackChannel(agentId: string, teamId: string, channelId: string, rules: Rules) {
  const name = `slack_post:${agentId}:${teamId}:${channelId}`
  if (rules[name] !== "allow" && rules[name] !== "ask") return undefined
  return agentSlackPostingTools(agentId, rules).find((tool) => tool.name === name)
}
