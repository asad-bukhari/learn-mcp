import { env } from "cloudflare:workers";
import {
  McpServer,
} from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import {
  identitySchema,
  listCompanyMembers,
  roleSchema,
  type Identity,
} from "./identity";
import { withSalesDb } from "./sales/db";
import { runCompareDesigns } from "./sales/compare";
import {
  businessQuestionNames,
  businessQuestionSchema,
  questionDefinitions,
} from "./sales/questions";
import { runFixedQuery } from "./sales/run";
import { describeSalesSchema } from "./sales/schema";

function result<T extends Record<string, unknown>>(data: T, summary: string) {
  return {
    content: [{ type: "text" as const, text: summary }],
    structuredContent: data,
  };
}

function identityFromAuthInfo(authInfo: { extra?: Record<string, unknown> } | undefined): Identity {
  const parsed = identitySchema.safeParse(authInfo?.extra?.identity);
  if (!parsed.success) {
    throw new Error("Missing verified identity for MCP request");
  }
  return parsed.data;
}

const scalarSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const salesRowSchema = z.record(z.string(), scalarSchema);

const schemaOutput = z.object({
  tables: z.array(z.object({
    schema: z.string(),
    name: z.string(),
    rowCount: z.number().int(),
    columns: z.array(z.object({
      name: z.string(),
      type: z.string(),
      nullable: z.boolean(),
    })),
    primaryKey: z.array(z.string()),
    uniqueKeys: z.array(z.object({
      name: z.string(),
      columns: z.array(z.string()),
    })),
    foreignKeys: z.array(z.object({
      name: z.string(),
      columns: z.array(z.string()),
      references: z.object({
        schema: z.string(),
        table: z.string(),
        columns: z.array(z.string()),
      }),
    })),
  })),
  notes: z.array(z.string()),
});

const businessAnswerOutput = z.object({
  question: businessQuestionSchema,
  rowCount: z.number().int(),
  columns: z.array(z.string()),
  rows: z.array(salesRowSchema),
});

const compareOutput = z.object({
  question: businessQuestionSchema,
  resultRowCounts: z.object({
    normalized: z.number().int(),
    flat: z.number().int(),
  }),
  differences: z.object({
    onlyInNormalized: z.array(z.object({
      key: z.string(),
      row: salesRowSchema,
    })),
    onlyInFlat: z.array(z.object({
      key: z.string(),
      row: salesRowSchema,
    })),
    changed: z.array(z.object({
      key: z.string(),
      field: z.string(),
      normalized: scalarSchema,
      flat: scalarSchema,
      delta: z.number().optional(),
    })),
  }),
  anomalies: z.array(z.object({
    kind: z.enum([
      "multi_value_cells",
      "inconsistent_customer_city",
      "row_count_mismatch",
    ]),
    summary: z.string(),
    examples: z.array(salesRowSchema),
  })),
  normalizedRows: z.array(salesRowSchema),
  flatRows: z.array(salesRowSchema),
});

function createServer(identity: Identity) {
  const server = new McpServer({
    name: "learn-mcp-step-05",
    version: "0.1.0",
  });

  server.registerTool("list_company_members", {
    description: "List the people in your company and their roles. Admin only: callers with the member role get a 403 Forbidden error.",
    inputSchema: z.object({}),
    outputSchema: z.object({
      members: z.array(z.object({
        userId: z.string(),
        name: z.string(),
        email: z.string(),
        role: roleSchema,
      })),
    }),
    annotations: { readOnlyHint: true },
  }, async () => {
    // Role is checked in the handler on every call, using the membership row
    // looked up for this request, not a role frozen into the token.
    if (identity.role !== "admin") {
      return {
        isError: true,
        structuredContent: {
          error: "forbidden",
          requiredRole: "admin",
          yourRole: identity.role,
        },
        content: [{
          type: "text" as const,
          text: "403 Forbidden: only company admins can list company members.",
        }],
      };
    }
    const members = await listCompanyMembers(env.AUTH_DB, identity.orgId);
    return result(
      { members },
      `Returned ${members.length} company member(s).`,
    );
  });

  server.registerTool("describe_schema", {
    description: `Use when the user wants to understand or explain the sales database design: its tables, columns, keys and how tables link. Returns the sales tables (including staging.flat_sales for comparison) with each column's type and nullability, primary keys, unique keys, foreign keys and row counts for the signed-in user's company. Returns no sample rows and never runs SQL supplied by the caller.`,
    inputSchema: z.object({}),
    outputSchema: schemaOutput,
    annotations: { readOnlyHint: true },
  }, async () => {
    const schema = await withSalesDb(env, (client) =>
      describeSalesSchema(client, identity.orgId),
    );
    return result(
      schema,
      `Described ${schema.tables.length} sales tables with columns and keys for your company.`,
    );
  });

  server.registerTool("answer_business_question", {
    description: `Use when the user asks a sales question that one of the ten named questions answers for their company: ${businessQuestionNames.join(", ")}. Pick exactly one question name from the enum; the server runs that question's fixed, parameterized SQL scoped to the signed-in user's company. Never accepts SQL from the caller.`,
    inputSchema: z.object({
      question: businessQuestionSchema,
    }),
    outputSchema: businessAnswerOutput,
    annotations: { readOnlyHint: true },
  }, async ({ question }) => {
    const definition = questionDefinitions[question];
    const answer = await withSalesDb(env, (client) =>
      runFixedQuery(client, definition.normalizedSql, identity.orgId),
    );
    return result(
      {
        question,
        rowCount: answer.rows.length,
        columns: answer.columns,
        rows: answer.rows,
      },
      `Answered ${question} (${definition.title}) with ${answer.rows.length} row(s) for your company.`,
    );
  });

  server.registerTool("compare_designs", {
    description: `Use when the user asks why normalization matters or wants to compare the flat spreadsheet with the normalized tables. Pick a question name from the enum; the server runs that question against staging.flat_sales and the normalized tables for the signed-in user's company, then reports value differences and flat-table anomalies (multi-value cells, customers with conflicting cities, and row-count differences). Never accepts SQL from the caller.`,
    inputSchema: z.object({
      question: businessQuestionSchema,
    }),
    outputSchema: compareOutput,
    annotations: { readOnlyHint: true },
  }, async ({ question }) => {
    const comparison = await withSalesDb(env, (client) =>
      runCompareDesigns(client, identity.orgId, question),
    );
    const differenceCount =
      comparison.differences.onlyInNormalized.length +
      comparison.differences.onlyInFlat.length +
      comparison.differences.changed.length;
    return result(
      { ...comparison },
      `Compared ${question} between the flat spreadsheet and the normalized tables: ${differenceCount} difference(s) and ${comparison.anomalies.length} anomaly(ies).`,
    );
  });

  return server;
}

export function createStockroomHandler() {
  return createMcpHandler(
    (ctx) => createServer(identityFromAuthInfo(ctx.authInfo)),
    { route: "/mcp" },
  );
}
