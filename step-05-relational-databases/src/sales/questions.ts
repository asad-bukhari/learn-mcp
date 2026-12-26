import { z } from "zod";

/**
 * The complete list of questions a caller may choose. The model picks a name;
 * it never supplies SQL or a company id. Every query takes the signed-in
 * user's company as its one parameter ($1).
 */
export const businessQuestionSchema = z.enum([
  "monthly_revenue",
  "top_products",
  "top_customers",
  "revenue_by_category",
  "average_order_value",
  "sales_by_city",
  "top_products_by_units",
  "largest_orders",
  "product_price_summary",
  "monthly_order_volume",
]);
export type BusinessQuestion = z.infer<typeof businessQuestionSchema>;

export const businessQuestionNames = businessQuestionSchema.options;

export type QuestionDefinition = {
  title: string;
  normalizedSql: string;
  flatSql: string;
  keyFields: string[];
  valueFields: string[];
};

export const questionDefinitions: Record<BusinessQuestion, QuestionDefinition> = {
  monthly_revenue: {
    title: "Revenue and orders by month",
    normalizedSql: `
      select to_char(o.order_date, 'YYYY-MM') as month,
             count(distinct o.order_id)::int as orders,
             round(sum(oi.quantity * oi.unit_price), 2)::float8 as revenue
      from orders o
      join order_items oi
        on oi.org_id = o.org_id and oi.order_id = o.order_id
      where o.org_id = $1
      group by 1
      order by 1
    `,
    flatSql: `
      select to_char(order_date, 'YYYY-MM') as month,
             count(distinct order_id)::int as orders,
             round(sum(quantity * unit_price), 2)::float8 as revenue
      from staging.flat_sales
      where org_id = $1
      group by 1
      order by 1
    `,
    keyFields: ["month"],
    valueFields: ["orders", "revenue"],
  },

  top_products: {
    title: "Top 10 products by revenue",
    normalizedSql: `
      select p.name as product_name,
             c.name as category,
             sum(oi.quantity)::int as units_sold,
             round(sum(oi.quantity * oi.unit_price), 2)::float8 as revenue
      from products p
      join categories c
        on c.org_id = p.org_id and c.category_id = p.category_id
      join order_items oi
        on oi.org_id = p.org_id and oi.product_id = p.product_id
      where p.org_id = $1
      group by p.product_id, p.name, c.name
      order by revenue desc, product_name
      limit 10
    `,
    flatSql: `
      select product_name,
             category,
             sum(quantity)::int as units_sold,
             round(sum(quantity * unit_price), 2)::float8 as revenue
      from staging.flat_sales
      where org_id = $1
      group by product_name, category
      order by revenue desc, product_name
      limit 10
    `,
    keyFields: ["product_name"],
    valueFields: ["category", "units_sold", "revenue"],
  },

  top_customers: {
    title: "Top 10 customers by revenue",
    normalizedSql: `
      select c.email as customer_email,
             c.name as customer_name,
             c.city as city,
             count(distinct o.order_id)::int as orders,
             round(coalesce(sum(oi.quantity * oi.unit_price), 0), 2)::float8 as revenue
      from customers c
      left join orders o
        on o.org_id = c.org_id and o.customer_id = c.customer_id
      left join order_items oi
        on oi.org_id = o.org_id and oi.order_id = o.order_id
      where c.org_id = $1
      group by c.customer_id, c.email, c.name, c.city
      order by revenue desc, customer_email
      limit 10
    `,
    flatSql: `
      select customer_email,
             customer_name,
             customer_city as city,
             count(distinct order_id)::int as orders,
             round(sum(quantity * unit_price), 2)::float8 as revenue
      from staging.flat_sales
      where org_id = $1
      group by customer_email, customer_name, customer_city
      order by revenue desc, customer_email
      limit 10
    `,
    keyFields: ["customer_email", "city"],
    valueFields: ["customer_name", "orders", "revenue"],
  },

  revenue_by_category: {
    title: "Revenue by category",
    normalizedSql: `
      select c.name as category,
             sum(oi.quantity)::int as units_sold,
             round(sum(oi.quantity * oi.unit_price), 2)::float8 as revenue
      from categories c
      join products p
        on p.org_id = c.org_id and p.category_id = c.category_id
      join order_items oi
        on oi.org_id = p.org_id and oi.product_id = p.product_id
      where c.org_id = $1
      group by c.category_id, c.name
      order by revenue desc, category
    `,
    flatSql: `
      select category,
             sum(quantity)::int as units_sold,
             round(sum(quantity * unit_price), 2)::float8 as revenue
      from staging.flat_sales
      where org_id = $1
      group by category
      order by revenue desc, category
    `,
    keyFields: ["category"],
    valueFields: ["units_sold", "revenue"],
  },

  average_order_value: {
    title: "Order count, average order value and total revenue",
    normalizedSql: `
      with order_totals as (
        select o.order_id,
               sum(oi.quantity * oi.unit_price) as total
        from orders o
        join order_items oi
          on oi.org_id = o.org_id and oi.order_id = o.order_id
        where o.org_id = $1
        group by o.order_id
      )
      select count(*)::int as orders,
             round(avg(total), 2)::float8 as average_order_value,
             round(sum(total), 2)::float8 as total_revenue
      from order_totals
    `,
    flatSql: `
      with order_totals as (
        select order_id,
               sum(quantity * unit_price) as total
        from staging.flat_sales
        where org_id = $1
        group by order_id
      )
      select count(*)::int as orders,
             round(avg(total), 2)::float8 as average_order_value,
             round(sum(total), 2)::float8 as total_revenue
      from order_totals
    `,
    keyFields: [],
    valueFields: ["orders", "average_order_value", "total_revenue"],
  },

  sales_by_city: {
    title: "Customers, orders and revenue by customer city",
    normalizedSql: `
      select c.city,
             count(distinct c.customer_id)::int as customers,
             count(distinct o.order_id)::int as orders,
             round(coalesce(sum(oi.quantity * oi.unit_price), 0), 2)::float8 as revenue
      from customers c
      left join orders o
        on o.org_id = c.org_id and o.customer_id = c.customer_id
      left join order_items oi
        on oi.org_id = o.org_id and oi.order_id = o.order_id
      where c.org_id = $1
      group by c.city
      order by revenue desc, city
    `,
    flatSql: `
      select customer_city as city,
             count(distinct customer_email)::int as customers,
             count(distinct order_id)::int as orders,
             round(sum(quantity * unit_price), 2)::float8 as revenue
      from staging.flat_sales
      where org_id = $1
      group by customer_city
      order by revenue desc, city
    `,
    keyFields: ["city"],
    valueFields: ["customers", "orders", "revenue"],
  },

  top_products_by_units: {
    title: "Top 10 products by units sold",
    normalizedSql: `
      select p.name as product_name,
             sum(oi.quantity)::int as units_sold,
             round(sum(oi.quantity * oi.unit_price), 2)::float8 as revenue
      from products p
      join order_items oi
        on oi.org_id = p.org_id and oi.product_id = p.product_id
      where p.org_id = $1
      group by p.product_id, p.name
      order by units_sold desc, product_name
      limit 10
    `,
    flatSql: `
      select product_name,
             sum(quantity)::int as units_sold,
             round(sum(quantity * unit_price), 2)::float8 as revenue
      from staging.flat_sales
      where org_id = $1
      group by product_name
      order by units_sold desc, product_name
      limit 10
    `,
    keyFields: ["product_name"],
    valueFields: ["units_sold", "revenue"],
  },

  largest_orders: {
    title: "Top 10 orders by total value",
    normalizedSql: `
      select o.order_id,
             round(sum(oi.quantity * oi.unit_price), 2)::float8 as order_total,
             count(*)::int as line_items,
             sum(oi.quantity)::int as units
      from orders o
      join order_items oi
        on oi.org_id = o.org_id and oi.order_id = o.order_id
      where o.org_id = $1
      group by o.order_id
      order by order_total desc, o.order_id
      limit 10
    `,
    flatSql: `
      select order_id,
             round(sum(quantity * unit_price), 2)::float8 as order_total,
             count(*)::int as line_items,
             sum(quantity)::int as units
      from staging.flat_sales
      where org_id = $1
      group by order_id
      order by order_total desc, order_id
      limit 10
    `,
    keyFields: ["order_id"],
    valueFields: ["order_total", "line_items", "units"],
  },

  product_price_summary: {
    title: "Lowest and highest sale price per product",
    normalizedSql: `
      select p.name as product_name,
             min(oi.unit_price)::float8 as lowest_price,
             max(oi.unit_price)::float8 as highest_price,
             count(*)::int as sale_lines,
             sum(oi.quantity)::int as units_sold
      from products p
      join order_items oi
        on oi.org_id = p.org_id and oi.product_id = p.product_id
      where p.org_id = $1
      group by p.product_id, p.name
      order by product_name
    `,
    flatSql: `
      select product_name,
             min(unit_price)::float8 as lowest_price,
             max(unit_price)::float8 as highest_price,
             count(*)::int as sale_lines,
             sum(quantity)::int as units_sold
      from staging.flat_sales
      where org_id = $1
      group by product_name
      order by product_name
    `,
    keyFields: ["product_name"],
    valueFields: ["lowest_price", "highest_price", "sale_lines", "units_sold"],
  },

  monthly_order_volume: {
    title: "Orders and order-line count by month",
    normalizedSql: `
      select to_char(o.order_date, 'YYYY-MM') as month,
             count(distinct o.order_id)::int as orders,
             count(oi.order_id)::int as line_items
      from orders o
      join order_items oi
        on oi.org_id = o.org_id and oi.order_id = o.order_id
      where o.org_id = $1
      group by 1
      order by 1
    `,
    flatSql: `
      select to_char(order_date, 'YYYY-MM') as month,
             count(distinct order_id)::int as orders,
             count(*)::int as line_items
      from staging.flat_sales
      where org_id = $1
      group by 1
      order by 1
    `,
    keyFields: ["month"],
    valueFields: ["orders", "line_items"],
  },
};
