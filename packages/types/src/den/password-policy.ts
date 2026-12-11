export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 32;

export type PasswordRuleId =
  | "password_too_short"
  | "password_too_long"
  | "password_missing_uppercase"
  | "password_missing_lowercase"
  | "password_missing_special_character"
  | "password_missing_digit";

export type PasswordRule = {
  id: PasswordRuleId;
  label: string;
  message: string;
  test: (password: string) => boolean;
};

export const PASSWORD_RULES: readonly PasswordRule[] = [
  {
    id: "password_too_short",
    label: `At least ${MIN_PASSWORD_LENGTH} characters`,
    message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
    test: (password) => password.length >= MIN_PASSWORD_LENGTH,
  },
  {
    id: "password_too_long",
    label: `At most ${MAX_PASSWORD_LENGTH} characters`,
    message: `Password must be at most ${MAX_PASSWORD_LENGTH} characters.`,
    test: (password) => password.length <= MAX_PASSWORD_LENGTH,
  },
  {
    id: "password_missing_uppercase",
    label: "An uppercase letter (A–Z)",
    message: "Password must include at least one uppercase letter.",
    test: (password) => /[A-Z]/u.test(password),
  },
  {
    id: "password_missing_lowercase",
    label: "A lowercase letter (a–z)",
    message: "Password must include at least one lowercase letter.",
    test: (password) => /[a-z]/u.test(password),
  },
  {
    id: "password_missing_special_character",
    label: "A symbol, such as ! or #",
    message: "Password must include at least one special character.",
    test: (password) => /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/u.test(password),
  },
  {
    id: "password_missing_digit",
    label: "A number (0–9)",
    message: "Password must include at least one digit.",
    test: (password) => /[0-9]/u.test(password),
  },
];

export function firstFailedPasswordRule(password: string): PasswordRule | null {
  return PASSWORD_RULES.find((rule) => !rule.test(password)) ?? null;
}
