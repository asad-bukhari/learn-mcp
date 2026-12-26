import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { findFirstMembership, findMembership } from "./identity";
import { fetchClientMetadataResource } from "./oauth-network";

export type AuthEnv = {
  AUTH_DB: D1Database;
  BETTER_AUTH_SECRET: string;
};

/**
 * The Worker builds its auth instance for the request's own origin so the
 * issuer and MCP resource always match the host Claude or ChatGPT connected to.
 */
export function createAuth(input: AuthEnv & { baseURL: string }) {
  const origin = new URL(input.baseURL).origin;
  const database = input.AUTH_DB;

  const auth = betterAuth({
    database,
    secret: input.BETTER_AUTH_SECRET,
    baseURL: origin,
    trustedOrigins: [origin],
    emailAndPassword: { enabled: true },
    // The jwt plugin's /token route mints browser session JWTs with the same
    // key as OAuth access tokens. MCP clients use /oauth2/token instead.
    disabledPaths: ["/token"],
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            // First sign-in creates a personal company where the user is admin.
            const existing = await findFirstMembership(database, user.id);
            if (existing) return;
            await auth.api.createOrganization({
              body: {
                name: `${user.name || user.email}'s company`,
                slug: `personal-${user.id}`,
                userId: user.id,
              },
            });
          },
        },
      },
    },
    plugins: [
      jwt({
        // Session JWTs are not OAuth access tokens, so keep them out of headers.
        disableSettingJwtHeader: true,
      }),
      organization({
        creatorRole: "admin",
      }),
      mcp({
        loginPage: "/login",
        consentPage: "/consent",
        resource: `${origin}/mcp`,
        // MCP 2026-07-28 prefers Client ID Metadata Documents. Dynamic Client
        // Registration stays enabled only as an explicit fallback for older clients.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        postLogin: {
          page: "/login",
          shouldRedirect: () => false,
          // Bind the consent and token to the company the user connected with.
          consentReferenceId: async ({ user }) => {
            const membership = await findFirstMembership(database, user.id);
            return membership?.organizationId;
          },
        },
        customAccessTokenClaims: async ({ user, referenceId }) => {
          if (!user?.id) return {};
          const organizationId =
            referenceId ?? (await findFirstMembership(database, user.id))?.organizationId;
          if (!organizationId) return {};
          // Only put a company in the token if the user is still a member of it.
          const membership = await findMembership(database, user.id, organizationId);
          return membership ? { orgId: membership.organizationId } : {};
        },
      }),
      cimd({
        fetchClientMetadataResource,
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
  });

  return auth;
}

type CliStatement = {
  bind: (...values: unknown[]) => CliStatement;
  all: () => Promise<{ results: never[]; success: true; meta: { changes: 0; last_row_id: null } }>;
};

/**
 * `npx auth generate` runs in Node, where there is no D1 binding. An empty
 * D1-shaped database is enough for the CLI to introspect no tables and print
 * the full CREATE TABLE migration for the configured plugins.
 */
const cliDatabase = {
  prepare: (_sql: string): CliStatement => {
    const statement: CliStatement = {
      bind: () => statement,
      all: async () => ({
        results: [],
        success: true,
        meta: { changes: 0, last_row_id: null },
      }),
    };
    return statement;
  },
  batch: async () => [],
  exec: async () => ({ count: 0, duration: 0 }),
} as unknown as D1Database;

// The CLI loads this module and reads the exported instance's options. The
// Worker calls createAuth() per request with its real D1 binding and origin.
export const auth = createAuth({
  AUTH_DB: cliDatabase,
  BETTER_AUTH_SECRET: "cli-schema-generation-only-secret-not-used-at-runtime",
  baseURL: "https://example.com",
});
