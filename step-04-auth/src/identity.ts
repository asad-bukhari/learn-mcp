import { z } from "zod";

export const roleSchema = z.enum(["member", "admin"]);
export type Role = z.infer<typeof roleSchema>;

export const identitySchema = z.object({
  userId: z.string().min(1),
  orgId: z.string().min(1),
  role: roleSchema,
});
export type Identity = z.infer<typeof identitySchema>;

export type Membership = {
  organizationId: string;
  role: Role;
};

export type CompanyMember = {
  userId: string;
  name: string;
  email: string;
  role: Role;
};

type MemberRow = {
  organizationId: string;
  role: string;
};

function toMembership(row: MemberRow | null): Membership | null {
  if (!row) return null;
  const role = roleSchema.safeParse(row.role);
  if (!role.success) return null;
  return { organizationId: row.organizationId, role: role.data };
}

export async function findFirstMembership(
  db: D1Database,
  userId: string,
): Promise<Membership | null> {
  const row = await db
    .prepare(
      'SELECT "organizationId", "role" FROM "member" WHERE "userId" = ? ORDER BY "createdAt" ASC LIMIT 1',
    )
    .bind(userId)
    .first<MemberRow>();
  return toMembership(row);
}

export async function findMembership(
  db: D1Database,
  userId: string,
  organizationId: string,
): Promise<Membership | null> {
  const row = await db
    .prepare(
      'SELECT "organizationId", "role" FROM "member" WHERE "userId" = ? AND "organizationId" = ? LIMIT 1',
    )
    .bind(userId, organizationId)
    .first<MemberRow>();
  return toMembership(row);
}

export async function findFirstCompanyName(
  db: D1Database,
  userId: string,
): Promise<string | null> {
  const row = await db
    .prepare(
      'SELECT o."name" AS name FROM "member" m JOIN "organization" o ON o."id" = m."organizationId" WHERE m."userId" = ? ORDER BY m."createdAt" ASC LIMIT 1',
    )
    .bind(userId)
    .first<{ name: string }>();
  return row?.name ?? null;
}

export async function listCompanyMembers(
  db: D1Database,
  organizationId: string,
): Promise<CompanyMember[]> {
  const result = await db
    .prepare(
      'SELECT m."userId" AS userId, u."name" AS name, u."email" AS email, m."role" AS role FROM "member" m JOIN "user" u ON u."id" = m."userId" WHERE m."organizationId" = ? ORDER BY u."name" ASC, u."email" ASC',
    )
    .bind(organizationId)
    .all<CompanyMember>();
  return result.results;
}
