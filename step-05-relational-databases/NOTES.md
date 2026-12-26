# Step 05 notes

Live `/mcp` URL: https://learn-mcp-step-05.asadbukhari65813.workers.dev/mcp

## Normalization walkthrough

The source is `staging.flat_sales` from `db/migrations/0001_staging_flat_sales.sql`: 131 order-line rows for 75 orders and 10 customers in 2025 under the demo company `org_id = 'demo'`. Customer and product facts repeat on every row, three rows hold two products in one cell, Maya Chen's rows disagree on her city, Liam O'Connor has only one order line, and products can have no row until they are ordered.

### 1NF: First normal form

**Rule:** each column holds one atomic value; a cell may not hold a list of values or a repeating group.

**What breaks it:** `staging.flat_sales.product_name` and `staging.flat_sales.category` on `sheet_row` 24, 55 and 78:

- 24: `Barcode Scanner (USB); Packing Tape 2in` / `Office Equipment; Shipping Supplies` (paid 125.50 = 119.00 + 6.50)
- 55: `Heavy-Duty Storage Bin; Packing Tape 2in` / `Shelving & Storage; Shipping Supplies` (paid 31.00 = 24.50 + 6.50)
- 78: `Desktop Label Dispenser; Thermal Label Roll 4x6` / `Labels & Packaging; Labels & Packaging` (paid 83.50 = 64.00 + 19.50)

**Migration:** `db/migrations/0002_normalize_1nf.sql` creates `staging.flat_sales_1nf` and moves the data into it. Every cell now holds one product, category and price; the three bundles become six rows. 131 flat rows become 134 atomic rows. The original `staging.flat_sales` stays untouched for the later `compare_designs` tool.

### 2NF: Second normal form

**Rule:** the relation is in 1NF, and every non-key column depends on the whole primary key, not on only part of a composite key.

**What breaks it:** in `staging.flat_sales_1nf` one order line is keyed by `(org_id, order_id, product_name)`:

- `order_date`, `customer_name`, `customer_email` and `customer_city` depend only on `(org_id, order_id)`, not on the product.
- `category` depends only on `(org_id, product_name)`, not on the order.

**Migration:** `db/migrations/0003_normalize_2nf.sql` splits the line into:

- `staging.orders_2nf` keyed by `(org_id, order_id)`: `order_date`, `customer_name`, `customer_email`, `customer_city`
- `staging.products_2nf` keyed by `(org_id, product_name)`: `category`
- `staging.order_items_2nf` keyed by `(org_id, order_id, product_name)`: `quantity`, `unit_price`, with composite foreign keys to the other two tables (both include `org_id`)

`unit_price` stays on the order line because it is the price for that sale. The catalog's current price is added in the 3NF migration; keeping both is explained below.

### 3NF: Third normal form

**Rule:** the tables are in 2NF, and no non-key column depends on another non-key column; every fact is stored once, in the table its key describes.

**What breaks it:** in `staging.orders_2nf`, `customer_name` and `customer_city` depend on the non-key column `customer_email`, not on the order key. They repeat on every order, which is how Maya Chen ended up with both `Austin, TX` and `Round Rock, TX`. Category names also repeat across `products_2nf`; the same migration gives categories their own key and has products reference it.

**Migration:** `db/migrations/0004_normalize_3nf.sql` creates and loads the final five tables, then drops the intermediate 1NF/2NF tables. It keeps `staging.flat_sales` for comparison.

- Maya's city is taken from her latest order, so `customers.city` is `Round Rock, TX` once, and her 11 orders point to that customer.
- `products.list_price` is the current catalog price (the latest price seen): for `Thermal Label Roll 4x6` it is **19.50**.
- Each `order_items.unit_price` is the price charged on that sale: the same roll is **18.00** on early-2025 orders and **19.50** after the August 2025 increase.

### Copy on purpose: `order_items.unit_price`

Products has `list_price` for today's catalog, and order items also store `unit_price`. That deliberately repeats a fact and breaks strict 3NF, because the price at the time of sale belongs to the sale. If `order_items` joined to `products.list_price` instead, raising the catalog price would rewrite last year's invoice totals. Keeping `unit_price` on each line preserves the historical amount; `list_price` is only the current catalog price.

### Final tables and constraints

Every row is owned by `org_id` (the company from step 4). `org_id` is part of every primary key, every unique key and every foreign key, so one company cannot reference another company's row.

| Table | Primary key | Other keys and constraints |
| --- | --- | --- |
| `customers` | `(org_id, customer_id)` | `UNIQUE (org_id, email)`; checks for non-blank `org_id`, `name`, `city` and an email containing `@` |
| `categories` | `(org_id, category_id)` | `UNIQUE (org_id, name)`; checks for non-blank `org_id` and `name` |
| `products` | `(org_id, product_id)` | `UNIQUE (org_id, name)`; FK `(org_id, category_id)` -> `categories`; check `list_price > 0`; non-blank name and org |
| `orders` | `(org_id, order_id)` | FK `(org_id, customer_id)` -> `customers`; non-blank org and order id |
| `order_items` | `(org_id, order_id, product_id)` | FKs `(org_id, order_id)` -> `orders` and `(org_id, product_id)` -> `products`; checks `quantity > 0` and `unit_price > 0`; non-blank org |

Indexes on `products (org_id, category_id)`, `orders (org_id, customer_id)` and `order_items (org_id, product_id)` support joins and per-company filters.

**Demo data loaded (`org_id = 'demo'`):** 10 customers, 4 categories, 10 products, 75 orders, 134 order items, plus the 131 original `staging.flat_sales` rows. A cross-company product insert referencing another company's category is refused by `products_category_fk`; negative quantity is refused by `order_items_quantity_positive`; blank customer name is refused by `customers_name_not_blank`.

### Seed script: copy demo data into my company

`scripts/seed.ts` (`npm run seed -- <orgId>`) replaces any existing business rows for the signed-in company and copies the demo company's customers, categories, products, orders, order items and staging rows under that `org_id`. Local ids such as `cust-001`, `prod-001` and `SO-2025-0001` stay the same because every key also includes `org_id`. It runs in one transaction and refuses to seed `demo` into itself.

Get your company's `org_id` after signing in to the step-05 server (from the `member` table in `step-05`'s D1 database), then run:

```powershell
npm run seed -- <orgId>
```

The seeding helper prints the row counts it copied.

## Mermaid ER diagram

```mermaid
erDiagram
    CUSTOMERS ||--o{ ORDERS : "places"
    CATEGORIES ||--o{ PRODUCTS : "classifies"
    ORDERS ||--|{ ORDER_ITEMS : "contains"
    PRODUCTS ||--o{ ORDER_ITEMS : "is sold as"

    CUSTOMERS {
        text org_id PK "company; part of every key"
        text customer_id PK
        text name
        text email UK "unique within org_id"
        text city
    }

    CATEGORIES {
        text org_id PK
        text category_id PK
        text name UK "unique within org_id"
    }

    PRODUCTS {
        text org_id PK
        text product_id PK
        text name UK "unique within org_id"
        text category_id FK
        numeric list_price "current catalog price"
    }

    ORDERS {
        text org_id PK
        text order_id PK
        text customer_id FK
        date order_date
    }

    ORDER_ITEMS {
        text org_id PK
        text order_id PK, FK
        text product_id PK, FK
        integer quantity
        numeric unit_price "price at time of sale, a copy on purpose"
    }
```

All primary keys shown above are composite keys that include `org_id`; all foreign keys include `org_id` to match the parent's composite key and keep companies isolated. `staging.flat_sales` (the original 131-row spreadsheet) is intentionally left out of the final design diagram.
