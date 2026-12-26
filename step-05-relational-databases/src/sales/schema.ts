import type { Client } from "pg";

export type SchemaColumn = {
  name: string;
  type: string;
  nullable: boolean;
};

export type SchemaKey = {
  name: string;
  columns: string[];
};

export type SchemaForeignKey = {
  name: string;
  columns: string[];
  references: {
    schema: string;
    table: string;
    columns: string[];
  };
};

export type SchemaTable = {
  schema: string;
  name: string;
  rowCount: number;
  columns: SchemaColumn[];
  primaryKey: string[];
  uniqueKeys: SchemaKey[];
  foreignKeys: SchemaForeignKey[];
};

export type SalesSchema = {
  tables: SchemaTable[];
  notes: string[];
};

// Only the sales tables this step teaches are described, in reading order.
// schema_migrations and the auth database stay out of the result.
const SALES_TABLES = [
  ["public", "customers"],
  ["public", "categories"],
  ["public", "products"],
  ["public", "orders"],
  ["public", "order_items"],
  ["staging", "flat_sales"],
] as const;

const SALES_TABLE_FILTER = SALES_TABLES
  .map(([schema, table]) => `('${schema}', '${table}')`)
  .join(", ");

const TABLES_SQL = `
  select n.nspname as "schema", c.relname as "table"
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where c.relkind = 'r'
    and (n.nspname, c.relname) in (${SALES_TABLE_FILTER})
  order by n.nspname, c.relname
`;

const COLUMNS_SQL = `
  select n.nspname as "schema",
         c.relname as "table",
         a.attname as "name",
         format_type(a.atttypid, a.atttypmod) as "type",
         not a.attnotnull as "nullable"
  from pg_attribute a
  join pg_class c on c.oid = a.attrelid
  join pg_namespace n on n.oid = c.relnamespace
  where a.attnum > 0
    and not a.attisdropped
    and c.relkind = 'r'
    and (n.nspname, c.relname) in (${SALES_TABLE_FILTER})
  order by n.nspname, c.relname, a.attnum
`;

const CONSTRAINTS_SQL = `
  select n.nspname as "schema",
         c.relname as "table",
         con.conname as "name",
         con.contype as "kind",
         array_to_json(array(
           select a.attname
           from unnest(con.conkey) with ordinality as k(attnum, ord)
           join pg_attribute a
             on a.attrelid = con.conrelid and a.attnum = k.attnum
           order by k.ord
         )) as "columns",
         rn.nspname as "referencedSchema",
         rc.relname as "referencedTable",
         case when con.confrelid <> 0 then array_to_json(array(
           select a.attname
           from unnest(con.confkey) with ordinality as k(attnum, ord)
           join pg_attribute a
             on a.attrelid = con.confrelid and a.attnum = k.attnum
           order by k.ord
         )) else null end as "referencedColumns"
  from pg_constraint con
  join pg_class c on c.oid = con.conrelid
  join pg_namespace n on n.oid = c.relnamespace
  left join pg_class rc on rc.oid = con.confrelid
  left join pg_namespace rn on rn.oid = rc.relnamespace
  where con.contype in ('p', 'f', 'u')
    and c.relkind = 'r'
    and (n.nspname, c.relname) in (${SALES_TABLE_FILTER})
  order by n.nspname, c.relname, con.contype, con.conname
`;

const ROW_COUNTS_SQL = `
  select 'public.customers' as "tableKey", count(*)::int as "rowCount"
    from public.customers where org_id = $1
  union all
  select 'public.categories', count(*)::int from public.categories where org_id = $1
  union all
  select 'public.products', count(*)::int from public.products where org_id = $1
  union all
  select 'public.orders', count(*)::int from public.orders where org_id = $1
  union all
  select 'public.order_items', count(*)::int from public.order_items where org_id = $1
  union all
  select 'staging.flat_sales', count(*)::int from staging.flat_sales where org_id = $1
`;

type TableRow = { schema: string; table: string };
type ColumnRow = SchemaColumn & { schema: string; table: string };
type ConstraintRow = {
  schema: string;
  table: string;
  name: string;
  kind: "p" | "f" | "u";
  columns: string[];
  referencedSchema: string | null;
  referencedTable: string | null;
  referencedColumns: string[] | null;
};
type RowCountRow = { tableKey: string; rowCount: number };

export async function describeSalesSchema(
  client: Client,
  orgId: string,
): Promise<SalesSchema> {
  const tableResult = await client.query<TableRow>(TABLES_SQL);
  const columnResult = await client.query<ColumnRow>(COLUMNS_SQL);
  const constraintResult = await client.query<ConstraintRow>(CONSTRAINTS_SQL);
  const countResult = await client.query<RowCountRow>(ROW_COUNTS_SQL, [orgId]);

  const countByTable = new Map(
    countResult.rows.map((row) => [row.tableKey, row.rowCount]),
  );
  const tableKey = (schema: string, table: string) => `${schema}.${table}`;

  const tableMap = new Map<string, SchemaTable>();
  for (const row of tableResult.rows) {
    const key = tableKey(row.schema, row.table);
    tableMap.set(key, {
      schema: row.schema,
      name: row.table,
      rowCount: countByTable.get(key) ?? 0,
      columns: [],
      primaryKey: [],
      uniqueKeys: [],
      foreignKeys: [],
    });
  }

  for (const row of columnResult.rows) {
    const table = tableMap.get(tableKey(row.schema, row.table));
    if (!table) continue;
    table.columns.push({
      name: row.name,
      type: row.type,
      nullable: row.nullable,
    });
  }

  for (const row of constraintResult.rows) {
    const table = tableMap.get(tableKey(row.schema, row.table));
    if (!table) continue;
    if (row.kind === "p") {
      table.primaryKey = row.columns;
    } else if (row.kind === "u") {
      table.uniqueKeys.push({ name: row.name, columns: row.columns });
    } else {
      table.foreignKeys.push({
        name: row.name,
        columns: row.columns,
        references: {
          schema: row.referencedSchema ?? "",
          table: row.referencedTable ?? "",
          columns: row.referencedColumns ?? [],
        },
      });
    }
  }

  const orderedTables = SALES_TABLES
    .map(([schema, name]) => tableMap.get(tableKey(schema, name)))
    .filter((table): table is SchemaTable => Boolean(table));

  return {
    tables: orderedTables,
    notes: [
      "Every sales table includes org_id in its primary key, unique keys and foreign keys, so one company cannot reference another company's row.",
      "rowCount is the number of rows for the signed-in user's company only.",
      "order_items.unit_price is the price at the time of sale, kept on purpose; products.list_price is the current catalog price.",
    ],
  };
}
