import assert from "node:assert/strict";
import { test } from "node:test";
import { isAwsSsoVerificationUrl } from "../src/den/inference.js";

test("AWS device approval links on every AWS sign-in host are accepted", () => {
  for (const url of [
    "https://device.sso.us-west-2.amazonaws.com/?user_code=ABCD-EFGH",
    "https://d-0000000000.awsapps.com/start/#/device?user_code=ABCD-EFGH",
    "https://ssoins-fixture.portal.us-west-2.app.aws/sign-in#/device",
    "https://device.sso.us-west-2.api.aws/",
    "https://us-east-1.signin.aws/platform/device?user_code=ABCD-EFGH",
    "https://device.sso.cn-northwest-1.amazonaws.com.cn/verify#/device",
    "https://login.awsapps.cn/start/#/device",
    "https://aws.amazon.com:443/activate#/device",
  ]) assert.equal(isAwsSsoVerificationUrl(url), true, url);
});

test("Non-AWS, lookalike, credentialed and non-HTTPS links are rejected", () => {
  for (const url of [
    "not a url",
    "http://device.sso.us-west-2.amazonaws.com/",
    "https://signin.example.test/start/#/device",
    "https://awsapps.com.evil.com/start/#/device",
    "https://evilawsapps.com/start/#/device",
    "https://us-east-1.notsignin.aws/platform/device",
    "https://device.sso.notapi.aws/",
    "https://www.amazon.com/start/#/device",
    "https://account:password@login.awsapps.com/start/#/device",
    "https://login.awsapps.com:8443/start/#/device",
  ]) assert.equal(isAwsSsoVerificationUrl(url), false, url);
});
