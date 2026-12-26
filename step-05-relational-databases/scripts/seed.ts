import { Client } from "pg";

const DEMO_ORG = "demo";

const rawArgs = process.argv.slice(2);
const orgId = (rawArgs[0] === "--org" ? rawArgs[1] : rawArgs[0])?.trim();

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

if (!orgId) {
  fail("Usage: npm run seed -- <orgId> (the company id from your signed-in account's D1 row).");
}
if (orgId === DEMO_ORG) {
  fail("Refusing to seed the demo company into itself; pass your own company's org_id.");
}
if (!process.env.DATABASE_URL) {
  fail("DATABASE_URL is not set. Add your Neon connection string to .dev.vars and try again.");
}

const client = new Client({ connectionString: process.env.DATABASE_URL });
client.on("error", (error) => console.error("Seed client error:", error.message));

await client.connect();
try {
  await client.query("begin");

  const demo = await client.query<{ count: number }>(
    "select count(*)::int as count from customers where org_id = $1",
    [DEMO_ORG],
  );
  if (demo.rows[0].count === 0) {
    throw new Error("Demo data is missing. Run the migrations before seeding a company.");
  }

  // Replace any earlier seed for this company, children first so FKs allow it.
  await client.query("delete from order_items where org_id = $1", [orgId]);
  await client.query("delete from orders where org_id = $1", [orgId]);
  await client.query("delete from products where org_id = $1", [orgId]);
  await client.query("delete from categories where org_id = $1", [orgId]);
  await client.query("delete from customers where org_id = $1", [orgId]);
  await client.query("delete from staging.flat_sales where org_id = $1", [orgId]);

  // Copy the demo company's rows under the signed-in company's org_id. Local
  // ids can be kept because every key and foreign key includes org_id.
  const customers = await client.query(
    `insert into customers (org_id, customer_id, name, email, city)
     select $1, customer_id, name, email, city from customers where org_id = $2`,
    [orgId, DEMO_ORG],
  );
  const categories = await client.query(
    `insert into categories (org_id, category_id, name)
     select $1, category_id, name from categories where org_id = $2`,
    [orgId, DEMO_ORG],
  );
  const products = await client.query(
    `insert into products (org_id, product_id, name, category_id, list_price)
     select $1, product_id, name, category_id, list_price from products where org_id = $2`,
    [orgId, DEMO_ORG],
  );
  const orders = await client.query(
    `insert into orders (org_id, order_id, customer_id, order_date)
     select $1, order_id, customer_id, order_date from orders where org_id = $2`,
    [orgId, DEMO_ORG],
  );
  const orderItems = await client.query(
    `insert into order_items (org_id, order_id, product_id, quantity, unit_price)
     select $1, order_id, product_id, quantity, unit_price from order_items where org_id = $2`,
    [orgId, DEMO_ORG],
  );
  const flatSales = await client.query(
    `insert into staging.flat_sales
       (org_id, sheet_row, order_id, order_date, customer_name, customer_email,
        customer_city, product_name, category, quantity, unit_price)
     select $1, sheet_row, order_id, order_date, customer_name, customer_email,
            customer_city, product_name, category, quantity, unit_price
     from staging.flat_sales where org_id = $2`,
    [orgId, DEMO_ORG],
  );

  await client.query("commit");
  console.log(
    `Seeded company ${orgId}: ${customers.rowCount} customers, ${categories.rowCount} categories, ` +
    `${products.rowCount} products, ${orders.rowCount} orders, ${orderItems.rowCount} order items, ` +
    `${flatSales.rowCount} staging rows.`,
  );
} catch (error) {
  await client.query("rollback");
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await client.end().catch((error: unknown) => {
    console.error("Seed client close error:", error);
  });
}
