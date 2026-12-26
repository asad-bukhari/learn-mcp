import type { Client } from "pg";
import {
  questionDefinitions,
  type BusinessQuestion,
} from "./questions";
import { runFixedQuery, type SalesRow } from "./run";

export type ChangedValue = {
  key: string;
  field: string;
  normalized: unknown;
  flat: unknown;
  delta?: number;
};

export type CompareDifferences = {
  onlyInNormalized: Array<{ key: string; row: SalesRow }>;
  onlyInFlat: Array<{ key: string; row: SalesRow }>;
  changed: ChangedValue[];
};

export type Anomaly = {
  kind: "multi_value_cells" | "inconsistent_customer_city" | "row_count_mismatch";
  summary: string;
  examples: SalesRow[];
};

export type CompareDesignsResult = {
  question: BusinessQuestion;
  resultRowCounts: { normalized: number; flat: number };
  differences: CompareDifferences;
  anomalies: Anomaly[];
  normalizedRows: SalesRow[];
  flatRows: SalesRow[];
};

export function rowKey(row: SalesRow, keyFields: string[]): string {
  if (keyFields.length === 0) return "(overall)";
  return keyFields
    .map((field) => `${field}=${String(row[field] ?? "")}`)
    .join(" | ");
}

function sameValue(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") {
    return Math.abs(a - b) < 1e-9;
  }
  return Object.is(a, b);
}

/**
 * Compares the same named question's rows from the normalized and flat
 * designs. Keys are matched first, then each metric in the definition.
 */
export function compareQuestionRows(
  question: BusinessQuestion,
  normalizedRows: SalesRow[],
  flatRows: SalesRow[],
): CompareDifferences {
  const definition = questionDefinitions[question];
  const normalizedByKey = new Map(
    normalizedRows.map((row) => [rowKey(row, definition.keyFields), row]),
  );
  const flatByKey = new Map(
    flatRows.map((row) => [rowKey(row, definition.keyFields), row]),
  );

  const onlyInNormalized: CompareDifferences["onlyInNormalized"] = [];
  const onlyInFlat: CompareDifferences["onlyInFlat"] = [];
  const changed: ChangedValue[] = [];

  for (const [key, row] of normalizedByKey) {
    if (!flatByKey.has(key)) onlyInNormalized.push({ key, row });
  }
  for (const [key, row] of flatByKey) {
    if (!normalizedByKey.has(key)) onlyInFlat.push({ key, row });
  }

  for (const [key, normalizedRow] of normalizedByKey) {
    const flatRow = flatByKey.get(key);
    if (!flatRow) continue;
    for (const field of definition.valueFields) {
      const normalizedValue = normalizedRow[field];
      const flatValue = flatRow[field];
      if (sameValue(normalizedValue, flatValue)) continue;
      const change: ChangedValue = {
        key,
        field,
        normalized: normalizedValue,
        flat: flatValue,
      };
      if (typeof normalizedValue === "number" && typeof flatValue === "number") {
        change.delta = normalizedValue - flatValue;
      }
      changed.push(change);
    }
  }

  onlyInNormalized.sort((a, b) => a.key.localeCompare(b.key));
  onlyInFlat.sort((a, b) => a.key.localeCompare(b.key));
  changed.sort((a, b) => a.key.localeCompare(b.key) || a.field.localeCompare(b.field));

  return { onlyInNormalized, onlyInFlat, changed };
}

const ROW_COUNTS_SQL = `
  select (select count(*)::int from staging.flat_sales where org_id = $1) as "flatRows",
         (select count(*)::int from order_items where org_id = $1) as "normalizedOrderItems"
`;

const MULTI_VALUE_SQL = `
  select sheet_row as "sheetRow",
         order_id as "orderId",
         product_name as "productName",
         category
  from staging.flat_sales
  where org_id = $1
    and (product_name like '%;%' or category like '%;%')
  order by sheet_row
  limit 20
`;

const CITY_CONFLICTS_SQL = `
  select customer_email as "customerEmail",
         customer_name as "customerName",
         string_agg(distinct customer_city, ' | ' order by customer_city) as cities,
         count(*)::int as rows
  from staging.flat_sales
  where org_id = $1
  group by customer_email, customer_name
  having count(distinct customer_city) > 1
  order by customer_email
  limit 20
`;

type CountRow = { flatRows: number; normalizedOrderItems: number };

export async function runCompareDesigns(
  client: Client,
  orgId: string,
  question: BusinessQuestion,
): Promise<CompareDesignsResult> {
  const definition = questionDefinitions[question];
  const normalized = await runFixedQuery(client, definition.normalizedSql, orgId);
  const flat = await runFixedQuery(client, definition.flatSql, orgId);
  const counts = await client.query<CountRow>(ROW_COUNTS_SQL, [orgId]);
  const multi = await client.query<SalesRow>(MULTI_VALUE_SQL, [orgId]);
  const cities = await client.query<SalesRow>(CITY_CONFLICTS_SQL, [orgId]);

  const anomalies: Anomaly[] = [];
  const countsRow = counts.rows[0];

  if (multi.rows.length > 0) {
    anomalies.push({
      kind: "multi_value_cells",
      summary: `${multi.rows.length} flat row(s) hold more than one product or category in one cell, which breaks first normal form.`,
      examples: multi.rows,
    });
  }

  if (cities.rows.length > 0) {
    anomalies.push({
      kind: "inconsistent_customer_city",
      summary: `${cities.rows.length} customer(s) have more than one city across their flat rows, the update anomaly normalization removes.`,
      examples: cities.rows,
    });
  }

  if (countsRow && countsRow.flatRows !== countsRow.normalizedOrderItems) {
    anomalies.push({
      kind: "row_count_mismatch",
      summary: `staging.flat_sales has ${countsRow.flatRows} row(s), while the normalized order_items has ${countsRow.normalizedOrderItems}; bundled cells become separate order lines.`,
      examples: [],
    });
  }

  return {
    question,
    resultRowCounts: {
      normalized: normalized.rows.length,
      flat: flat.rows.length,
    },
    differences: compareQuestionRows(question, normalized.rows, flat.rows),
    anomalies,
    normalizedRows: normalized.rows,
    flatRows: flat.rows,
  };
}
