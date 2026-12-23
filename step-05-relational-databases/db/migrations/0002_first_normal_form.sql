-- 0002: first normal form (1NF).
--
-- Rule: every cell holds one value, and there are no lists or repeating groups.
-- Broken by, in staging.flat_sales: product_name, category, unit_price and quantity.
-- Four rows hold lists in them, such as "Sugar 5kg; Paper Towels, Pack of 12".
--
-- Fix: one row per product on an order. Prices and quantities can now be real numbers.

CREATE TABLE staging.sales_1nf (
	org_id         text          NOT NULL,
	order_no       text          NOT NULL,
	product_name   text          NOT NULL,
	line_no        integer       NOT NULL,
	order_date     date          NOT NULL,
	customer_name  text          NOT NULL,
	customer_email text          NOT NULL,
	customer_city  text          NOT NULL,
	category       text          NOT NULL,
	unit_price     numeric(12,2) NOT NULL,
	quantity       integer       NOT NULL,
	-- What identifies a row: this product, on this order, of this company.
	PRIMARY KEY (org_id, order_no, product_name)
);

-- string_to_array splits a list at each "; ". unnest turns the four lists into rows side by
-- side, so the first product keeps the first price. A cell with one value becomes one row.
INSERT INTO staging.sales_1nf
	(org_id, order_no, product_name, line_no, order_date, customer_name, customer_email,
	 customer_city, category, unit_price, quantity)
SELECT f.org_id, f.order_no, item.product_name,
	row_number() OVER (PARTITION BY f.org_id, f.order_no ORDER BY f.line_no, item.position),
	f.order_date, f.customer_name, f.customer_email, f.customer_city,
	item.category, item.unit_price::numeric(12,2), item.quantity::integer
FROM staging.flat_sales AS f
CROSS JOIN LATERAL unnest(
	string_to_array(f.product_name, '; '),
	string_to_array(f.category, '; '),
	string_to_array(f.unit_price, '; '),
	string_to_array(f.quantity, '; ')
) WITH ORDINALITY AS item (product_name, category, unit_price, quantity, position);
