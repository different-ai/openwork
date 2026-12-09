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
