-- 0003: Second normal form (2NF)
--
-- Rule: the table is in 1NF, and every non-key column depends on the whole
-- primary key, not just part of a composite key.
--
-- In staging.flat_sales_1nf the key of an order line is
-- (org_id, order_id, product_name). These columns depend on only part of it:
--   * order_date, customer_name, customer_email and customer_city depend only
--     on (org_id, order_id), the order part of the key;
--   * category depends only on (org_id, product_name), the product part.
--
-- Split the line into orders, products and order_items. unit_price stays on
-- order_items as the price for this sale; the product's current list price is
-- added to products in the 3NF migration (and both are kept on purpose).

create table staging.orders_2nf (
  org_id text not null,
  order_id text not null,
  order_date date not null,
  customer_name text not null,
  customer_email text not null,
  customer_city text not null,
  primary key (org_id, order_id)
);

create table staging.products_2nf (
  org_id text not null,
  product_name text not null,
  category text not null,
  primary key (org_id, product_name)
);

create table staging.order_items_2nf (
  org_id text not null,
  order_id text not null,
  product_name text not null,
  quantity integer not null check (quantity > 0),
  unit_price numeric(10, 2) not null check (unit_price > 0),
  primary key (org_id, order_id, product_name),
  foreign key (org_id, order_id)
    references staging.orders_2nf (org_id, order_id),
  foreign key (org_id, product_name)
    references staging.products_2nf (org_id, product_name)
);

insert into staging.orders_2nf
  (org_id, order_id, order_date, customer_name, customer_email, customer_city)
select distinct on (org_id, order_id)
  org_id, order_id, order_date, customer_name, customer_email, customer_city
from staging.flat_sales_1nf
order by org_id, order_id, line_id;

insert into staging.products_2nf (org_id, product_name, category)
select distinct on (org_id, product_name)
  org_id, product_name, category
from staging.flat_sales_1nf
order by org_id, product_name, line_id;

insert into staging.order_items_2nf
  (org_id, order_id, product_name, quantity, unit_price)
select org_id, order_id, product_name, quantity, unit_price
from staging.flat_sales_1nf;
