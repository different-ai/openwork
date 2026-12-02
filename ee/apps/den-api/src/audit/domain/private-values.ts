import type { PrivateValueEventReport, PrivateValueFillReport } from "@openwork/types/den/private-value-fills"
import type { AuditChangeEventInput } from "../request-capture.js"
import { auditChangeEvent, auditText, organizationParent, targetResource } from "./snapshot.js"

const outcomes: Record<PrivateValueFillReport["result"], Pick<AuditChangeEventInput, "action" | "category" | "outcome" | "reasonCode">> = {
  filled: { action: "private_value.filled", category: "access", outcome: "succeeded" },
  declined: { action: "private_value.fill_declined", category: "access", outcome: "denied", reasonCode: "member_declined" },
  refused: { action: "private_value.fill_refused", category: "security", outcome: "denied", reasonCode: "organization_rule" },
}

export function privateValueFillEvent(organizationId: string, report: PrivateValueFillReport): AuditChangeEventInput | null {
  const { outcome, ...classification } = outcomes[report.result]
  const site = auditText(report.site)
  const event = auditChangeEvent({
    ...classification,
    before: null,
    after: { site, fields: [{ field: auditText(report.field), source: report.source, program: auditText(report.program) }], ...(report.approval ? { approval: report.approval } : {}) },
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
}

export function privateValueChangeEvent(organizationId: string, report: PrivateValueEventReport): AuditChangeEventInput | null {
  const target = auditText(report.target)
  const program = auditText(report.program)
  const event = auditChangeEvent({
    ...changes[report.kind],
    before: null,
    after: { target, field: auditText(report.field), program },
    resources: [targetResource("private_value_choice", report.id, target ?? program), organizationParent(organizationId)],
  })
  return event && { ...event, outcome: "succeeded", idempotencyKey: `private_value_choice:${report.id}` }
}
