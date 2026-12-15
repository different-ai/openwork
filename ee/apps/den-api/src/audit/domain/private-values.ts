import type { PrivateValueEventReport, PrivateValueFillReport } from "@openwork/types/den/private-value-fills"
import type { AuditChangeEventInput } from "../request-capture.js"
import { AUDIT_TEXT_WITHHELD, auditChangeEvent, auditText, organizationParent, targetResource } from "./snapshot.js"

function auditProgram(value: string | undefined) {
  if (value === undefined) return null
  return /^[\p{L}\p{N}._+-]+$/u.test(value) ? auditText(value) : AUDIT_TEXT_WITHHELD
}

function auditTarget(value: string | undefined) {
  if (value === undefined) return null
  if (auditText(value, 500) === AUDIT_TEXT_WITHHELD) return AUDIT_TEXT_WITHHELD
  if (value.startsWith("run ")) {
    const program = auditProgram(value.slice(4))
    return program === AUDIT_TEXT_WITHHELD ? program : `run ${program}`
  }
  const request = /^(?:(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS) )?(https?:\/\/\S+)$/i.exec(value)
  if (!request) return auditProgram(value)
  const url = URL.parse(request[2])
  return url ? auditText(`${request[1] ? `${request[1]} ` : ""}${url.origin}`) : AUDIT_TEXT_WITHHELD
}

const outcomes: Record<PrivateValueFillReport["result"], Pick<AuditChangeEventInput, "action" | "category" | "outcome" | "reasonCode">> = {
  filled: { action: "private_value.filled", category: "access", outcome: "succeeded" },
  declined: { action: "private_value.fill_declined", category: "access", outcome: "denied", reasonCode: "member_declined" },
  refused: { action: "private_value.fill_refused", category: "security", outcome: "denied", reasonCode: "organization_rule" },
}

export function privateValueFillEvent(organizationId: string, report: PrivateValueFillReport): AuditChangeEventInput | null {
  const { outcome, ...classification } = outcomes[report.result]
  const site = auditTarget(report.site)
  const event = auditChangeEvent({
    ...classification,
    before: null,
    after: {
      site, fields: [{ field: auditText(report.field), source: report.source, program: auditProgram(report.program) }],
      ...(report.approval ? { approval: report.approval } : {}),
      ...(report.secret ? { secretName: auditText(report.secret) } : {}),
      ...(report.decidedBy ? { decidedBy: { layer: report.decidedBy.layer, name: auditText(report.decidedBy.name) } } : {}),
      ...(report.automatic !== undefined ? { automatic: report.automatic } : {}),
    },
    resources: [targetResource("private_value_fill", report.id, site), organizationParent(organizationId)],
  })
  return event && { ...event, outcome, idempotencyKey: `private_value_fill:${report.id}` }
}

const changes: Record<PrivateValueEventReport["kind"], Pick<AuditChangeEventInput, "action" | "category">> = {
  always_granted: { action: "private_value.always_granted", category: "access" },
  always_revoked: { action: "private_value.always_revoked", category: "access" },
  command_remembered: { action: "private_value.command_remembered", category: "access" },
  command_forgotten: { action: "private_value.command_forgotten", category: "access" },
  terminal_source_removed: { action: "private_value.terminal_source_removed", category: "security" },
  hands_off_enabled: { action: "private_value.hands_off_enabled", category: "access" },
  hands_off_disabled: { action: "private_value.hands_off_disabled", category: "access" },
  ask_setting_changed: { action: "private_value.ask_setting_changed", category: "access" },
  ask_anyway_set: { action: "private_value.ask_anyway_set", category: "access" },
  ask_anyway_cleared: { action: "private_value.ask_anyway_cleared", category: "access" },
  access_requested: { action: "private_value.access_requested", category: "security" },
  access_request_withdrawn: { action: "private_value.access_request_withdrawn", category: "access" },
}

export function privateValueChangeEvent(organizationId: string, report: PrivateValueEventReport): AuditChangeEventInput | null {
  const target = auditTarget(report.target)
  const program = auditProgram(report.program)
  const event = auditChangeEvent({
    ...changes[report.kind],
    before: null,
    after: {
      target, field: auditText(report.field), program,
      ...(report.secret ? { secretName: auditText(report.secret) } : {}),
      ...(report.setting ? { setting: auditText(report.setting) } : {}),
    },
    resources: [targetResource("private_value_choice", report.id, target ?? program), organizationParent(organizationId)],
  })
  return event && { ...event, outcome: "succeeded", idempotencyKey: `private_value_choice:${report.id}` }
}
