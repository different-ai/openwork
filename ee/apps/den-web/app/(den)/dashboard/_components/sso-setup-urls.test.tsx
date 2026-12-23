import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SsoSetupUrls } from "./sso-setup-urls";

for (const kind of ["saml", "oidc"] as const) {
  test(`${kind} setup offers only the URLs for that protocol`, () => {
    const urls = { kind, signInUrl: "/sign-in", redirectUrl: "/oidc-callback", acsUrl: "/saml-acs", metadataUrl: "/saml-metadata" };
    const html = renderToStaticMarkup(<SsoSetupUrls connection={urls} copiedKey={null} onCopy={() => {}} />);
    assert.match(html, /Sign-in URL/);
    for (const value of [urls.acsUrl, urls.metadataUrl]) assert.equal(html.includes(value), kind === "saml");
    assert.equal(html.includes(urls.redirectUrl), kind === "oidc");
    assert.equal((html.match(/>Copy</g) ?? []).length, kind === "saml" ? 3 : 2);
  });
}
