export type Microsoft365Feature =
  | "mailRead"
  | "mailDraft"
  | "mailSend"
  | "mailManage"
  | "calendarRead"
  | "calendarWrite"
  | "filesRead"
  | "filesWrite"
  | "filesReadAll"
  | "filesFull"
  | "sitesRead"
  | "teamsChatRead"
  | "teamsChatSend"
  | "teamsTranscriptRead"
  | "directoryRead"
  | "teamsChannelList"
  | "teamsChannelRead"
  | "teamsChannelSend"

export const MICROSOFT_365_DEFAULT_FEATURES: readonly Microsoft365Feature[] = [
  "mailRead",
  "calendarRead",
  "filesRead",
]

export const MICROSOFT_365_FEATURES: readonly Microsoft365Feature[] = [
  "calendarRead",
  "calendarWrite",
  "mailDraft",
  "mailSend",
  "mailManage",
  "mailRead",
  "filesRead",
  "filesWrite",
  "filesReadAll",
  "filesFull",
  "sitesRead",
  "teamsChatRead",
  "teamsChatSend",
  "teamsTranscriptRead",
  "directoryRead",
  "teamsChannelList",
  "teamsChannelRead",
  "teamsChannelSend",
]
