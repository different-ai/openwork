import assert from "node:assert/strict";
import { test } from "node:test";
import { firstFailedPasswordRule, MAX_PASSWORD_LENGTH } from "@openwork/types/den/password-policy";
import { passwordMeetsRules, passwordRuleStates } from "./password-rules";

const unmet = (password: string) => passwordRuleStates(password).filter((rule) => !rule.met).map((rule) => rule.id);

test("lists each rule the server would reject, before the person submits", () => {
  assert.deepEqual(unmet(""), [
    "password_too_short", "password_missing_uppercase", "password_missing_lowercase",
    "password_missing_special_character", "password_missing_digit",
  ]);
  assert.deepEqual(unmet("longpassword1"), ["password_missing_uppercase", "password_missing_special_character"]);
  assert.deepEqual(unmet("Longpassword1"), ["password_missing_special_character"]);
  assert.deepEqual(unmet("Longpassword1!"), []);
});

test("only shows the maximum length once it is exceeded", () => {
  assert.equal(passwordRuleStates("Aa1!aaaa").some((rule) => rule.id === "password_too_long"), false);
  assert.deepEqual(unmet(`Aa1!${"a".repeat(MAX_PASSWORD_LENGTH)}`), ["password_too_long"]);
});

test("the form accepts exactly the passwords the server's rules accept", () => {
  for (const password of ["", "short1A!", "Aa1!aaa", "alllowercase1!", "ALLUPPER1!", "NoSymbol12", "NoDigits!!", "Longpassword1!", `Aa1!${"a".repeat(40)}`]) {
    assert.equal(passwordMeetsRules(password), firstFailedPasswordRule(password) === null, password);
  }
});

test("edge characters tick the same rules the server enforces", () => {
  const cases: Array<[string, string[]]> = [
    ["Élongpass1!", ["password_missing_uppercase"]],
    ["ÉLONGPASS1!", ["password_missing_lowercase"]],
    ["Longpass 1a", ["password_missing_special_character"]],
    ["Longpass1😀", ["password_missing_special_character"]],
    ["Longpass1€", ["password_missing_special_character"]],
    ["Longpass１!", ["password_missing_digit"]],
    ["Longpass٣!", ["password_missing_digit"]],
    ["Aa1!aaa", ["password_too_short"]],
    ["Aa1!aaaa", []],
    [`Aa1!${"a".repeat(28)}`, []],
  ];
  for (const [password, expected] of cases) {
    assert.deepEqual(unmet(password), expected, password);
    assert.equal(firstFailedPasswordRule(password)?.id ?? null, expected[0] ?? null, password);
  }
});

test("labels name the exact characters that count", () => {
  const labels = passwordRuleStates("").map((rule) => rule.label);
  assert.ok(labels.includes("An uppercase letter (A–Z)"));
  assert.ok(labels.includes("A lowercase letter (a–z)"));
  assert.ok(labels.includes("A number (0–9)"));
});
