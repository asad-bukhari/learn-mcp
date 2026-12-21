import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { extractSignedOAuthQuery } from "../src/pages";
import { migrateAuthDb } from "./db";

const ORIGIN = "https://example.com";
const MCP_URL = `${ORIGIN}/mcp`;
const REDIRECT_URI = "https://client.example/callback";

function workerFetch(path: string, init: RequestInit = {}) {
  const url = path.startsWith("http") ? path : `${ORIGIN}${path}`;
  return exports.default.fetch(new Request(url, { redirect: "manual", ...init }));
}

function jsonPost(path: string, body: unknown, headers: Record<string, string> = {}) {
  return workerFetch(path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      origin: ORIGIN,
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function cookieFrom(response: Response): string {
  const setCookies = typeof response.headers.getSetCookie === "function"
    ? response.headers.getSetCookie()
    : [response.headers.get("set-cookie") ?? ""];
  return setCookies
    .filter(Boolean)
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

function base64Url(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

async function pkcePair() {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64Url(new Uint8Array(digest)) };
}

function decodeJwtPayload(token: string): Record<string, unknown> {
  const encoded = token.split(".")[1].replaceAll("-", "+").replaceAll("_", "/");
  const padded = encoded + "=".repeat((4 - (encoded.length % 4)) % 4);
  return JSON.parse(atob(padded)) as Record<string, unknown>;
}

type OAuthClient = { client_id: string; client_secret?: string };

async function registerTestClient(): Promise<OAuthClient> {
  const response = await jsonPost("/api/auth/oauth2/register", {
    client_name: "Test MCP client",
    redirect_uris: [REDIRECT_URI],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    application_type: "web",
  });
  expect(response.status).toBe(201);
  return (await response.json()) as OAuthClient;
}

async function signUp(email: string, name: string, password = "correct-horse-battery") {
  const response = await jsonPost("/api/auth/sign-up/email", { name, email, password });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { user: { id: string; email: string } };
  return { cookie: cookieFrom(response), user: body.user, password };
}

async function getAccessToken(options: {
  client: OAuthClient;
  email: string;
  password: string;
  name: string;
  useLoginPage?: boolean;
}) {
  const { client, email, password, name } = options;
  const { verifier, challenge } = await pkcePair();
  const authorizeParams = new URLSearchParams({
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: REDIRECT_URI,
    scope: "openid profile email",
    state: "state-1",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: MCP_URL,
  });

  let cookie = "";
  let userId = "";

  if (options.useLoginPage) {
    const created = await signUp(email, name, password);
    userId = created.user.id;
    const signOut = await workerFetch("/api/auth/sign-out", {
      method: "POST",
      headers: {
        cookie: created.cookie,
        origin: ORIGIN,
        "content-type": "application/json",
      },
      body: "{}",
    });
    expect(signOut.status).toBe(200);

    const authorize = await workerFetch(`/api/auth/oauth2/authorize?${authorizeParams}`, {
      headers: { accept: "text/html" },
    });
    expect(authorize.status).toBe(302);
    const loginUrl = new URL(authorize.headers.get("location")!, ORIGIN);
    expect(loginUrl.pathname).toBe("/login");
    const loginPage = await workerFetch(`${loginUrl.pathname}${loginUrl.search}`);
    expect(loginPage.status).toBe(200);
    expect(await loginPage.text()).toContain('id="oauth-query"');

    const signedQuery = extractSignedOAuthQuery(loginUrl.search);
    expect(signedQuery).toBeTruthy();
    const signIn = await jsonPost("/api/auth/sign-in/email", {
      email,
      password,
      oauth_query: signedQuery,
    });
    expect(signIn.status).toBe(200);
    cookie = cookieFrom(signIn);
    const signInBody = (await signIn.json()) as { url?: string };
    expect(signInBody.url).toContain("/consent");
  } else {
    const created = await signUp(email, name, password);
    userId = created.user.id;
    cookie = created.cookie;
  }

  const authorize = await workerFetch(`/api/auth/oauth2/authorize?${authorizeParams}`, {
    headers: { cookie, accept: "text/html" },
  });
  expect(authorize.status).toBe(302);
  const consentUrl = new URL(authorize.headers.get("location")!, ORIGIN);
  expect(consentUrl.pathname).toBe("/consent");

  const consentPage = await workerFetch(`${consentUrl.pathname}${consentUrl.search}`, {
    headers: { cookie },
  });
  expect(consentPage.status).toBe(200);
  const consentHtml = await consentPage.text();
  expect(consentHtml).toContain("Test MCP client");
  expect(consentHtml).toContain("client.example");

  const signedQuery = extractSignedOAuthQuery(consentUrl.search);
  expect(signedQuery).toBeTruthy();
  const consent = await jsonPost("/api/auth/oauth2/consent", {
    accept: true,
    oauth_query: signedQuery,
  }, { cookie });
  expect(consent.status).toBe(200);
  const consentBody = (await consent.json()) as { redirect: boolean; url: string };
  expect(consentBody.redirect).toBe(true);
  const callbackUrl = new URL(consentBody.url);
  const code = callbackUrl.searchParams.get("code");
  expect(code).toBeTruthy();
  expect(callbackUrl.searchParams.get("state")).toBe("state-1");

  const tokenResponse = await workerFetch("/api/auth/oauth2/token", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: code!,
      redirect_uri: REDIRECT_URI,
      client_id: client.client_id,
      code_verifier: verifier,
    }),
  });
  expect(tokenResponse.status).toBe(200);
  const tokens = (await tokenResponse.json()) as { access_token: string };
  return { accessToken: tokens.access_token, userId, clientId: client.client_id };
}

async function callMcpTool(accessToken: string, name: string, args: Record<string, unknown>) {
  const response = await workerFetch("/mcp", {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const text = await response.text();
  const data = text.split("\n").find((line) => line.startsWith("data:") && line.slice(5).trim());
  const message = JSON.parse(data ? data.slice(5).trim() : text) as {
    result?: {
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
      content?: Array<{ text?: string }>;
    };
    error?: { message: string };
  };
  if (message.error || !message.result) throw new Error(message.error?.message ?? "Missing tool result");
  return message.result;
}

describe("OAuth protection and discovery", () => {
  it("returns a 401 challenge and serves discovery metadata", async () => {
    await migrateAuthDb();
    const unauthorized = await workerFetch("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(unauthorized.status).toBe(401);
    const challenge = unauthorized.headers.get("www-authenticate") ?? "";
    expect(challenge).toContain("Bearer");
    expect(challenge).toContain("/.well-known/oauth-protected-resource/mcp");
    expect(unauthorized.headers.get("content-type")).toContain("application/json");

    const resourceMetadata = await workerFetch("/.well-known/oauth-protected-resource/mcp");
    expect(resourceMetadata.status).toBe(200);
    const resource = await resourceMetadata.json() as {
      resource: string;
      authorization_servers: string[];
    };
    expect(resource.resource).toBe(MCP_URL);
    expect(resource.authorization_servers).toEqual([`${ORIGIN}/api/auth`]);

    const authMetadata = await workerFetch("/.well-known/oauth-authorization-server/api/auth");
    expect(authMetadata.status).toBe(200);
    const metadata = await authMetadata.json() as {
      issuer: string;
      authorization_endpoint: string;
      token_endpoint: string;
      registration_endpoint?: string;
      client_id_metadata_document_supported?: boolean;
    };
    expect(metadata.issuer).toBe(`${ORIGIN}/api/auth`);
    expect(metadata.authorization_endpoint).toBe(`${ORIGIN}/api/auth/oauth2/authorize`);
    expect(metadata.token_endpoint).toBe(`${ORIGIN}/api/auth/oauth2/token`);
    expect(metadata.registration_endpoint).toBe(`${ORIGIN}/api/auth/oauth2/register`);
    expect(metadata.client_id_metadata_document_supported).toBe(true);
  });

  it("signs a user up with a personal admin company, issues a scoped token, and protects /mcp", async () => {
    await migrateAuthDb();
    const client = await registerTestClient();
    const { accessToken, userId, clientId } = await getAccessToken({
      client,
      email: "alice@example.com",
      name: "Alice",
      password: "correct-horse-battery",
    });

    const membership = await env.AUTH_DB
      .prepare('SELECT "organizationId", "role" FROM "member" WHERE "userId" = ?')
      .bind(userId)
      .first<{ organizationId: string; role: string }>();
    expect(membership?.role).toBe("admin");

    const claims = decodeJwtPayload(accessToken);
    expect(claims.sub).toBe(userId);
    expect(claims.azp).toBe(clientId);
    expect(claims.iss).toBe(`${ORIGIN}/api/auth`);
    expect(claims.orgId).toBe(membership?.organizationId);
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    expect(audience).toContain(MCP_URL);

    const created = await callMcpTool(accessToken, "create_note", {
      title: "Signed-in note",
      body: "Created through the OAuth-protected endpoint.",
      category: "general",
    });
    expect(created.isError).toBeFalsy();
    const note = created.structuredContent as { id: string; title: string };
    expect(note.title).toBe("Signed-in note");
    expect(await env.NOTES.get(
      `org:${membership?.organizationId}:user:${userId}:note:${note.id}`,
    )).not.toBeNull();
  });

  it("continues the OAuth flow after signing in on the login page", async () => {
    await migrateAuthDb();
    const client = await registerTestClient();
    const { accessToken, userId } = await getAccessToken({
      client,
      email: "bob@example.com",
      name: "Bob",
      password: "correct-horse-battery",
      useLoginPage: true,
    });
    const claims = decodeJwtPayload(accessToken);
    expect(claims.sub).toBe(userId);
  });

  it("continues the OAuth flow when a new account is created on the login page", async () => {
    await migrateAuthDb();
    const client = await registerTestClient();
    const { challenge } = await pkcePair();
    const authorizeParams = new URLSearchParams({
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: REDIRECT_URI,
      scope: "openid profile email",
      state: "state-signup",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: MCP_URL,
    });
    const authorize = await workerFetch(`/api/auth/oauth2/authorize?${authorizeParams}`, {
      headers: { accept: "text/html" },
    });
    expect(authorize.status).toBe(302);
    const loginUrl = new URL(authorize.headers.get("location")!, ORIGIN);
    const signedQuery = extractSignedOAuthQuery(loginUrl.search);
    expect(signedQuery).toBeTruthy();
    const signUpResponse = await jsonPost("/api/auth/sign-up/email", {
      name: "Dana",
      email: "dana@example.com",
      password: "correct-horse-battery",
      oauth_query: signedQuery,
    });
    expect(signUpResponse.status).toBe(200);
    expect(cookieFrom(signUpResponse)).toContain("better-auth");
    const body = (await signUpResponse.json()) as { url?: string };
    expect(body.url).toContain("/consent");
  });

  it("re-checks the membership role on every call and refuses removed members", async () => {
    await migrateAuthDb();
    const client = await registerTestClient();
    const { accessToken, userId } = await getAccessToken({
      client,
      email: "carol@example.com",
      name: "Carol",
      password: "correct-horse-battery",
    });
    const membership = await env.AUTH_DB
      .prepare('SELECT "organizationId" FROM "member" WHERE "userId" = ?')
      .bind(userId)
      .first<{ organizationId: string }>();
    expect(membership).toBeTruthy();

    // Demote after the token was issued. The token still carries the company
    // claim, but the handler looks up the current role and denies admin tools.
    await env.AUTH_DB
      .prepare('UPDATE "member" SET "role" = ? WHERE "userId" = ?')
      .bind("member", userId)
      .run();
    const denied = await callMcpTool(accessToken, "list_company_members", {});
    expect(denied.isError).toBe(true);
    expect(denied.content?.[0]?.text).toContain("403 Forbidden");

    // Remove membership altogether: /mcp refuses the token's company claim.
    await env.AUTH_DB
      .prepare('DELETE FROM "member" WHERE "userId" = ?')
      .bind(userId)
      .run();
    const removed = await workerFetch("/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(removed.status).toBe(403);
  });
});
