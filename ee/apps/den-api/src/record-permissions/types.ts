import type { RecordPermissionRecordKind, RecordPermissionSubjectKind } from "@openwork-ee/den-db/schema"
import type { RecordPermissionAccess } from "@openwork/types/den/record-permissions"
import type { PersonalAgentTransaction } from "../personal-agents/access.js"

export type RecordPermissionCaller = { organizationId: string; memberId: string; isOrgAdmin: boolean }

export type RecordPermissionErrorCode =
  | "record_not_found" | "record_permission_not_found" | "record_permission_forbidden"
  | "record_permission_record_unsupported" | "record_permission_who_unsupported" | "record_permission_invalid"

export class RecordPermissionError extends Error {
  constructor(readonly code: RecordPermissionErrorCode, readonly explanation?: string) {
    super(code)
  }
}

export type RecordPermissionEventAction = "permission.granted" | "permission.revoked" | "permission.reset"

export type RecordKindEntry = {
  kind: string
  whole: RecordPermissionRecordKind
  parts: Readonly<Record<string, RecordPermissionRecordKind>>
  readOnly: readonly RecordPermissionRecordKind[]
  auditResourceType: string
  grantRefusal: string
  whoRefusal: string
  readOnlyRefusal: string
  access(caller: RecordPermissionCaller, recordId: string): Promise<{ recordId: string; canList: boolean; canGrant: boolean } | null>
  lockForChange(tx: PersonalAgentTransaction, input: { organizationId: string; recordId: string; actorMemberId: string }): Promise<void>
  enforces(input: { who: { kind: RecordPermissionSubjectKind; id: string }; recordId: string }): boolean
  starter?: {
    who(recordId: string): { kind: RecordPermissionSubjectKind; id: string }
    rows: readonly { recordKind: RecordPermissionRecordKind; access: RecordPermissionAccess; asksFirst: boolean }[]
  }
  names(organizationId: string, recordIds: readonly string[]): Promise<Map<string, string>>
  recordEvent(tx: PersonalAgentTransaction, input: { organizationId: string; recordId: string; actorMemberId: string; action: RecordPermissionEventAction; detail: Record<string, string | number | boolean | null> }): Promise<void>
}
