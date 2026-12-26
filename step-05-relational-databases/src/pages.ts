import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import type { createAuth } from "./auth";
import { findFirstCompanyName } from "./identity";

type Auth = ReturnType<typeof createAuth>;
type PublicClient = { client_name?: string; client_uri?: string };

/**
 * Keep only the parameters the OAuth provider signed. Custom page parameters
 * may share the URL, but they must not become part of `oauth_query`.
 */
export function extractSignedOAuthQuery(search: string): string | null {
  const params = new URLSearchParams(search);
  if (!params.has("sig")) return null;
  const signedNames = new Set(params.getAll("ba_param"));
  const signed = new URLSearchParams();
  for (const [key, value] of params) {
    if (key === "sig" || key === "ba_param" || signedNames.has(key)) {
      signed.append(key, value);
    }
  }
  return signed.toString();
}

function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
    },
  });
}

function pageShell(options: {
  title: string;
  body: string;
  script: string;
  nonce: string;
}): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(options.title)}</title>
<style nonce="${options.nonce}">
  body { font-family: system-ui, sans-serif; max-width: 32rem; margin: 3rem auto; padding: 0 1rem; color: #1f2937; }
  h1 { font-size: 1.5rem; }
  label { display: block; margin-top: 1rem; font-weight: 600; }
  input { width: 100%; padding: .5rem; margin-top: .25rem; box-sizing: border-box; }
  button { margin-top: 1rem; margin-right: .5rem; padding: .6rem 1rem; cursor: pointer; }
  .muted { color: #4b5563; font-size: .9rem; }
  .error { color: #b91c1c; margin-top: 1rem; }
  ul { padding-left: 1.25rem; }
</style>
</head>
<body>
${options.body}
<script nonce="${options.nonce}">
${options.script}
</script>
</body>
</html>`;
}

function errorPage(title: string, message: string): Response {
  const nonce = newNonce();
  return htmlResponse(pageShell({
    title,
    nonce,
    body: `<h1>${escapeHtml(title)}</h1><p class="error">${escapeHtml(message)}</p>`,
    script: "",
  }), 400);
}

/** The OAuth provider redirects here with the signed authorization query. */
export function loginPage(request: Request): Response {
  const url = new URL(request.url);
  const oauthQuery = extractSignedOAuthQuery(url.search) ?? "";
  const nonce = newNonce();
  const body = `
<h1>Sign in to Stockroom sales</h1>
<p class="muted">Use an email and password. A new account gets a personal company, and you are its admin.</p>
<form id="auth-form">
  <input type="hidden" id="oauth-query" value="${escapeHtml(oauthQuery)}">
  <label for="name">Name (new accounts)</label>
  <input id="name" name="name" autocomplete="name">
  <label for="email">Email</label>
  <input id="email" name="email" type="email" autocomplete="email" required>
  <label for="password">Password (at least 8 characters)</label>
  <input id="password" name="password" type="password" autocomplete="current-password" required minlength="8">
  <button type="submit" name="mode" value="signin">Sign in</button>
  <button type="submit" name="mode" value="signup">Create account</button>
</form>
<p id="error" class="error" role="alert"></p>`;
  const script = `
const form = document.getElementById("auth-form");
const errorBox = document.getElementById("error");
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  errorBox.textContent = "";
  const mode = event.submitter ? event.submitter.value : "signin";
  const endpoint = mode === "signup" ? "/api/auth/sign-up/email" : "/api/auth/sign-in/email";
  const body = {
    email: document.getElementById("email").value,
    password: document.getElementById("password").value,
  };
  if (mode === "signup") body.name = document.getElementById("name").value;
  const oauthQuery = document.getElementById("oauth-query").value;
  if (oauthQuery) body.oauth_query = oauthQuery;
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      errorBox.textContent = data.message || "Sign-in failed. Check your details and try again.";
      return;
    }
    window.location.assign(data.url || "/");
  } catch {
    errorBox.textContent = "Could not reach the sign-in server. Try again.";
  }
});`;
  return htmlResponse(pageShell({
    title: "Sign in · Stockroom sales",
    body,
    script,
    nonce,
  }));
}

function describeRedirect(uri: string): string {
  try {
    const parsed = new URL(uri);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.host;
  } catch {
    // Fall through to showing the raw value.
  }
  return uri;
}

/** The OAuth provider redirects here once a user has a session and must consent. */
export async function consentPage(
  auth: Auth,
  db: D1Database,
  request: Request,
): Promise<Response> {
  const url = new URL(request.url);
  const signedQuery = extractSignedOAuthQuery(url.search);
  if (!signedQuery) return errorPage("Invalid request", "Missing signed authorization query.");

  const { secret } = await auth.$context;
  if (!(await verifyOAuthQueryParams(signedQuery, secret))) {
    return errorPage("Invalid request", "The authorization request was changed or has expired.");
  }

  const params = new URLSearchParams(signedQuery);
  const clientId = params.get("client_id");
  const redirectUri = params.get("redirect_uri");
  if (!clientId || !redirectUri) {
    return errorPage("Invalid request", "The authorization request is missing a client or redirect URI.");
  }

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    // Sign in first; the login page sends the signed query back to the provider.
    return new Response(null, {
      status: 302,
      headers: { location: `/login?${signedQuery}` },
    });
  }

  let client: PublicClient;
  try {
    client = (await auth.api.getOAuthClientPublic({
      query: { client_id: clientId },
      headers: request.headers,
    })) as PublicClient;
  } catch {
    return errorPage("Unknown app", "This app is not registered or has been disabled.");
  }

  const clientName = client.client_name || "Unnamed app";
  const clientHost = (() => {
    try {
      const parsed = new URL(clientId);
      return parsed.protocol === "https:" ? parsed.host : null;
    } catch {
      return null;
    }
  })();
  const clientUri = client.client_uri?.startsWith("https://") ? client.client_uri : null;
  const scopes = (params.get("scope") ?? "").split(/\s+/).filter(Boolean);
  const companyName = await findFirstCompanyName(db, session.user.id);

  const body = `
<h1>Allow ${escapeHtml(clientName)} to use your company's sales data?</h1>
<p class="muted">Signed in as ${escapeHtml(session.user.email)}${companyName ? ` at ${escapeHtml(companyName)}` : ""}.</p>
<p>This app says it is <strong>${escapeHtml(clientName)}</strong>${clientHost ? ` from <strong>${escapeHtml(clientHost)}</strong>` : ""}.
${clientUri ? `<a href="${escapeHtml(clientUri)}" rel="noopener noreferrer">App website</a>.` : ""}
The app chose that name and website, so it does not prove who runs it.</p>
<p>After you approve, the app is sent to <strong>${escapeHtml(describeRedirect(redirectUri))}</strong>.</p>
<p>Requested access:</p>
<ul>${scopes.map((scope) => `<li>${escapeHtml(scope)}</li>`).join("") || "<li>Basic access</li>"}</ul>
<input type="hidden" id="oauth-query" value="${escapeHtml(signedQuery)}">
<button id="approve" type="button">Allow</button>
<button id="deny" type="button">Deny</button>
<p id="error" class="error" role="alert"></p>`;
  const script = `
const errorBox = document.getElementById("error");
async function decide(accept) {
  errorBox.textContent = "";
  try {
    const response = await fetch("/api/auth/oauth2/consent", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        accept,
        oauth_query: document.getElementById("oauth-query").value,
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      errorBox.textContent = data.error_description || data.message || "Could not complete consent.";
      return;
    }
    window.location.assign(data.url || "/");
  } catch {
    errorBox.textContent = "Could not reach the sign-in server. Try again.";
  }
}
document.getElementById("approve").addEventListener("click", () => decide(true));
document.getElementById("deny").addEventListener("click", () => decide(false));`;
  return htmlResponse(pageShell({
    title: "Allow access · Stockroom sales",
    body,
    script,
    nonce: newNonce(),
  }));
}
