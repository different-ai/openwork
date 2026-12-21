import { PASSWORD_RULES, type PasswordRuleId } from "@openwork/types/den/password-policy";

export type PasswordRuleState = { id: PasswordRuleId; label: string; met: boolean };

export function passwordRuleStates(password: string): PasswordRuleState[] {
  return PASSWORD_RULES
    .filter((rule) => rule.id !== "password_too_long" || !rule.test(password))
    .map((rule) => ({ id: rule.id, label: rule.label, met: rule.test(password) }));
}

export function passwordMeetsRules(password: string): boolean {
  return PASSWORD_RULES.every((rule) => rule.test(password));
}
