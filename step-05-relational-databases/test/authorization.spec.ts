import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { migrateAuthDb } from "./db";
import { adminIdentity, mcpClient, memberIdentity } from "./support";

describe("tenant and role authorization", () => {
  it("returns a 403-style error when a member calls list_company_members", async () => {
    const member = mcpClient(memberIdentity);
    const response = await member.callTool("list_company_members", {});
    expect(response.isError).toBe(true);
    expect(response.structuredContent).toEqual({
      error: "forbidden",
      requiredRole: "admin",
      yourRole: "member",
    });
    expect(response.content?.[0]?.text).toContain("403 Forbidden");
    expect(response.content?.[0]?.text).toContain("admin");
  });

  it("lets an admin list only their own company's members", async () => {
    await migrateAuthDb();
    const now = Date.now();
    await env.AUTH_DB.batch([
      env.AUTH_DB.prepare(
        'INSERT INTO "organization" ("id", "name", "slug", "createdAt") VALUES (?, ?, ?, ?)',
      ).bind("org-1", "Acme", "acme", now),
      env.AUTH_DB.prepare(
        'INSERT INTO "organization" ("id", "name", "slug", "createdAt") VALUES (?, ?, ?, ?)',
      ).bind("org-2", "Other Co", "other-co", now),
      env.AUTH_DB.prepare(
        'INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
      ).bind("user-admin", "Alice Admin", "alice@example.com", 1, now, now),
      env.AUTH_DB.prepare(
        'INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
      ).bind("user-member", "Bob Member", "bob@example.com", 1, now, now),
      env.AUTH_DB.prepare(
        'INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
      ).bind("user-other", "Cara Other", "cara@example.com", 1, now, now),
      env.AUTH_DB.prepare(
        'INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)',
      ).bind("member-1", "org-1", "user-admin", "admin", now),
      env.AUTH_DB.prepare(
        'INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)',
      ).bind("member-2", "org-1", "user-member", "member", now),
      env.AUTH_DB.prepare(
        'INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)',
      ).bind("member-3", "org-2", "user-other", "admin", now),
    ]);

    const admin = mcpClient(adminIdentity);
    const response = await admin.callTool("list_company_members", {});
    expect(response.isError).toBeFalsy();
    const members = response.structuredContent?.members as Array<Record<string, unknown>>;
    expect(members).toEqual([
      { userId: "user-admin", name: "Alice Admin", email: "alice@example.com", role: "admin" },
      { userId: "user-member", name: "Bob Member", email: "bob@example.com", role: "member" },
    ]);
    expect(response.content?.[0]?.text).toContain("2 company member(s)");
  });
});
