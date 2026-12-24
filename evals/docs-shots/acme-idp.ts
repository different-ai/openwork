import { createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * Acme's identity provider and LiteLLM proxy for the company SSO docs: an
 * OpenID Connect issuer that signs people in (or refuses them with the error
 * a scene asks for), and a proxy that lists the provider's models. Den reaches
 * it over http only because the docs world allowlists its origin.
 */

export const ACME_IDP_CLIENT_ID = "0oa8acmedocsclient";
export const ACME_IDP_CLIENT_SECRET = "docs-shots-client-secret";
export const ACME_IDP_SCOPE = "litellm.access";
export const ACME_IDP_MODELS = ["gpt-5.2", "claude-sonnet-4-5"];

/** What the identity provider does with the next sign-in: let the person in, or answer with an OAuth error. */
export type AcmeIdpAnswer = { kind: "approve" } | { kind: "error"; error: string };

export interface AcmeIdp extends AsyncDisposable {
  url: string;
  issuer: string;
  answer: AcmeIdpAnswer;
}

function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

export async function startAcmeIdp(port: number): Promise<AcmeIdp> {
  const url = `http://127.0.0.1:${port}`;
  const issuer = `${url}/oauth2/default`;
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...keys.publicKey.export({ format: "jwk" }), kid: "acme-docs", alg: "RS256", use: "sig" };
  const nonces = new Map<string, string>();

  const sign = (claims: Record<string, unknown>) => {
    const input = `${base64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "acme-docs" }))}.${base64url(JSON.stringify(claims))}`;
    return `${input}.${createSign("RSA-SHA256").update(input).sign(keys.privateKey).toString("base64url")}`;
  };

  const idp: AcmeIdp = {
    url,
    issuer,
    answer: { kind: "approve" },
    async [Symbol.asyncDispose]() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const requestUrl = new URL(request.url ?? "/", url);
    const json = (status: number, value: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    switch (requestUrl.pathname) {
      case "/oauth2/default/.well-known/openid-configuration":
        return json(200, {
          issuer,
          authorization_endpoint: `${issuer}/v1/authorize`,
          token_endpoint: `${issuer}/v1/token`,
          jwks_uri: `${issuer}/v1/keys`,
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
        });
      case "/oauth2/default/v1/keys":
        return json(200, { keys: [jwk] });
      case "/oauth2/default/v1/authorize": {
        const back = new URL(requestUrl.searchParams.get("redirect_uri") ?? "");
        back.searchParams.set("state", requestUrl.searchParams.get("state") ?? "");
        if (idp.answer.kind === "error") {
          back.searchParams.set("error", idp.answer.error);
          back.searchParams.set("error_description", "Refused by the Acme identity provider.");
        } else {
          const code = randomUUID();
          nonces.set(code, requestUrl.searchParams.get("nonce") ?? "");
          back.searchParams.set("code", code);
        }
        response.writeHead(302, { location: back.toString() });
        return response.end();
      }
      case "/oauth2/default/v1/token": {
        const params = new URLSearchParams(await readBody(request));
        const code = params.get("code") ?? "";
        const nonce = nonces.get(code);
        nonces.delete(code);
        if (nonce === undefined) return json(400, { error: "invalid_grant" });
        const now = Math.floor(Date.now() / 1000);
        const person = { sub: "acme-alex", email: "alex@acme.dev", preferred_username: "alex@acme.dev", name: "Alex Rivera" };
        return json(200, {
          token_type: "Bearer",
          expires_in: 3600,
          scope: `openid profile offline_access ${ACME_IDP_SCOPE}`,
          refresh_token: `acme-refresh-${randomUUID()}`,
          access_token: sign({ iss: issuer, aud: "api://default", sub: person.sub, uid: person.sub, scp: [ACME_IDP_SCOPE], iat: now, exp: now + 3600 }),
          id_token: sign({ ...person, iss: issuer, aud: ACME_IDP_CLIENT_ID, nonce, iat: now, exp: now + 300 }),
        });
      }
      case "/v1/models":
        return json(200, { object: "list", data: ACME_IDP_MODELS.map((id) => ({ id, object: "model" })) });
      default:
        return json(404, { error: "not_found" });
    }
  };

  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      response.writeHead(500, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: String(error) }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  return idp;
}
