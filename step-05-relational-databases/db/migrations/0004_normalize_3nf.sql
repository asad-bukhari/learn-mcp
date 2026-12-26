-- 0004: Third normal form (3NF)
--
-- Rule: the tables are in 2NF, and no non-key column depends on another
-- non-key column; every fact is stored once, in the table its key describes.
--
-- In staging.orders_2nf, customer_name and customer_city depend on the
-- non-key customer_email, not on the order key. Email, name and city repeat on
-- every order, and Maya Chen's city disagrees on a missed row. Move the
-- customer into customers and let orders point to a customer_id.
--
-- category names repeat across product rows, so categories gets its own key
-- and products points to category_id. Products keeps the current list_price
-- (the latest price seen), while order_items.unit_price stays on every line
-- on purpose: it is the price at the time of sale, so a later catalog price
-- change cannot rewrite past invoices. That is a deliberate break from 3NF.
--
-- Every table is owned by org_id: org_id is in every primary key, every
-- unique key, and every foreign key, so one company cannot reference another
-- company's row (PostgreSQL composite foreign keys enforce this).

create table customers (
  org_id text not null,
  customer_id text not null,
  name text not null,
  email text not null,
  city text not null,
  constraint customers_pkey primary key (org_id, customer_id),
  constraint customers_email_unique unique (org_id, email),
  constraint customers_org_not_blank check (btrim(org_id) <> ''),
  constraint customers_name_not_blank check (btrim(name) <> ''),
  constraint customers_email_shape check (position('@' in email) > 1),
  constraint customers_city_not_blank check (btrim(city) <> '')
);

create table categories (
  org_id text not null,
  category_id text not null,
  name text not null,
  constraint categories_pkey primary key (org_id, category_id),
  constraint categories_name_unique unique (org_id, name),
  constraint categories_org_not_blank check (btrim(org_id) <> ''),
  constraint categories_name_not_blank check (btrim(name) <> '')
);

create table products (
  org_id text not null,
  product_id text not null,
  name text not null,
  category_id text not null,
  list_price numeric(10, 2) not null,
  constraint products_pkey primary key (org_id, product_id),
  constraint products_name_unique unique (org_id, name),
  constraint products_org_not_blank check (btrim(org_id) <> ''),
  constraint products_name_not_blank check (btrim(name) <> ''),
  constraint products_list_price_positive check (list_price > 0),
  constraint products_category_fk foreign key (org_id, category_id)
    references categories (org_id, category_id)
);

create table orders (
  org_id text not null,
  order_id text not null,
  customer_id text not null,
  order_date date not null,
  constraint orders_pkey primary key (org_id, order_id),
  constraint orders_org_not_blank check (btrim(org_id) <> ''),
  constraint orders_order_id_not_blank check (btrim(order_id) <> ''),
  constraint orders_customer_fk foreign key (org_id, customer_id)
    references customers (org_id, customer_id)
);

create table order_items (
  org_id text not null,
  order_id text not null,
  product_id text not null,
  quantity integer not null,
  -- Deliberate copy on purpose: the price charged on the sale date.
  unit_price numeric(10, 2) not null,
  constraint order_items_pkey primary key (org_id, order_id, product_id),
  constraint order_items_org_not_blank check (btrim(org_id) <> ''),
  constraint order_items_quantity_positive check (quantity > 0),
  constraint order_items_unit_price_positive check (unit_price > 0),
  constraint order_items_order_fk foreign key (org_id, order_id)
    references orders (org_id, order_id),
  constraint order_items_product_fk foreign key (org_id, product_id)
    references products (org_id, product_id)
);

-- Stable per-company ids; their values are copied unchanged by the seed
-- script because every key also includes org_id.
with latest_customer as (
  select distinct on (org_id, customer_email)
    org_id, customer_email, customer_name, customer_city
  from staging.orders_2nf
  order by org_id, customer_email, order_date desc, order_id desc
),
numbered as (
  select
    org_id, customer_email, customer_name, customer_city,
    'cust-' || lpad(row_number() over (partition by org_id order by customer_email)::text, 3, '0') as customer_id
  from latest_customer
)
insert into customers (org_id, customer_id, name, email, city)
select org_id, customer_id, customer_name, customer_email, customer_city
from numbered;

with category_names as (
  select distinct org_id, category
  from staging.products_2nf
),
numbered as (
  select
    org_id, category,
    'cat-' || lpad(row_number() over (partition by org_id order by category)::text, 3, '0') as category_id
  from category_names
)
insert into categories (org_id, category_id, name)
select org_id, category_id, category
from numbered;

with latest_price as (
  select distinct on (i.org_id, i.product_name)
    i.org_id, i.product_name, i.unit_price as list_price
  from staging.order_items_2nf i
  join staging.orders_2nf o
    on o.org_id = i.org_id and o.order_id = i.order_id
  order by i.org_id, i.product_name, o.order_date desc, o.order_id desc, i.unit_price desc
),
numbered as (
  select
    p.org_id, p.product_name, p.category, lp.list_price,
    'prod-' || lpad(row_number() over (partition by p.org_id order by p.product_name)::text, 3, '0') as product_id
  from staging.products_2nf p
  join latest_price lp
    on lp.org_id = p.org_id and lp.product_name = p.product_name
)
insert into products (org_id, product_id, name, category_id, list_price)
select n.org_id, n.product_id, n.product_name, c.category_id, n.list_price
from numbered n
join categories c
  on c.org_id = n.org_id and c.name = n.category;

insert into orders (org_id, order_id, customer_id, order_date)
select o.org_id, o.order_id, c.customer_id, o.order_date
from staging.orders_2nf o
join customers c
  on c.org_id = o.org_id and c.email = o.customer_email;

insert into order_items (org_id, order_id, product_id, quantity, unit_price)
select i.org_id, i.order_id, p.product_id, i.quantity, i.unit_price
from staging.order_items_2nf i
join products p
  on p.org_id = i.org_id and p.name = i.product_name;

create index products_category_idx on products (org_id, category_id);
create index orders_customer_idx on orders (org_id, customer_id);
create index order_items_product_idx on order_items (org_id, product_id);

-- Intermediate normalization tables have done their job; keep only the final
-- design and the original staging.flat_sales spreadsheet for comparison.
drop table staging.order_items_2nf;
drop table staging.products_2nf;
drop table staging.orders_2nf;
drop table staging.flat_sales_1nf;
