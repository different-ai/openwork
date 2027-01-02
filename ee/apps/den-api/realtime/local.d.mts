export type RoomSample = {
  component: "workspace_room"
  event: string
  restored?: number
  attachmentBytes?: number
  count?: number
  sent?: number
  coalesced?: number
}
export type LocalRooms = {
  origin: string
  key: string
  pid: number
  samples: RoomSample[]
  env: { OPENWORK_WORKSPACE_ROOM_URL: string; OPENWORK_WORKSPACE_ROOM_KEY: string }
  stop(): Promise<void>
}
export function localRooms(options?: { key?: string; port?: number }): Promise<LocalRooms>
