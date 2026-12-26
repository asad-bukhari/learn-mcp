import { requireMcpAuth } from "@better-auth/mcp";
import { createAuth } from "./auth";
import { findMembership, identitySchema } from "./identity";
import { consentPage, loginPage } from "./pages";
import { createStockroomHandler } from "./server";

const mcpHandler = createStockroomHandler();

function authFor(env: Env, request: Request) {
  if (!env.BETTER_AUTH_SECRET) {
    throw new Error(
      "BETTER_AUTH_SECRET is not set. Add it to .dev.vars locally and as a Worker secret when deployed.",
    );
  }
  const origin = new URL(request.url).origin;
  return createAuth({
    AUTH_DB: env.AUTH_DB,
    BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET,
    baseURL: origin,
  });
}

function forbidden(message: string): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      error: { code: -32003, message },
      id: null,
    }),
    {
      status: 403,
      headers: { "content-type": "application/json" },
    },
  );
}

async function handleProtectedMcp(
  request: Request,
  claims: Record<string, unknown>,
  env: Env,
): Promise<Response> {
  const userId = typeof claims.sub === "string" ? claims.sub : "";
  const orgId = typeof claims.orgId === "string" ? claims.orgId : "";
  if (!userId || !orgId) {
    return forbidden("The access token is missing a user or company.");
  }
  // The role is looked up in the membership table on every request, never
  // trusted from a token issued earlier.
  const membership = await findMembership(env.AUTH_DB, userId, orgId);
  if (!membership) {
    return forbidden("You are no longer a member of this company.");
  }
  const identity = identitySchema.parse({
    userId,
    orgId: membership.organizationId,
    role: membership.role,
  });

  const authorization = request.headers.get("authorization") ?? "";
  const token = authorization.toLowerCase().startsWith("bearer ")
    ? authorization.slice("bearer ".length).trim()
    : "";
  const resource = new URL(`${new URL(request.url).origin}/mcp`);

  return mcpHandler.fetch(request, {
    authInfo: {
      token,
      clientId: typeof claims.azp === "string" ? claims.azp : "unknown",
      scopes: typeof claims.scope === "string"
        ? claims.scope.split(/\s+/).filter(Boolean)
        : [],
      expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
      resource,
      extra: { identity },
    },
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === "/mcp") {
      // CORS preflight must not require an access token; the MCP handler
      // answers OPTIONS before it calls the server factory.
      if (request.method === "OPTIONS") return mcpHandler.fetch(request);
      const auth = authFor(env, request);
      const guarded = requireMcpAuth(
        auth,
        (req, claims) => handleProtectedMcp(req, claims, env),
        { resource: `${url.origin}/mcp` },
      );
      return guarded(request);
    }

    if (pathname === "/login") return loginPage(request);

    if (pathname === "/consent") {
      return consentPage(authFor(env, request), env.AUTH_DB, request);
    }

    if (
      pathname === "/api/auth" ||
      pathname.startsWith("/api/auth/") ||
      pathname.startsWith("/.well-known/")
    ) {
      const auth = authFor(env, request);
      return auth.handler(request);
    }

    if (pathname === "/") {
      return new Response(
        "Stockroom sales MCP server. Connect an MCP client to /mcp.\n",
        {
          status: 200,
          headers: {
            "content-type": "text/plain; charset=utf-8",
            "x-content-type-options": "nosniff",
          },
        },
      );
    }

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
