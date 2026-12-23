-- 0003: second normal form (2NF).
--
-- Rule: 1NF, and every other column depends on the WHOLE key, not on part of it.
-- The key of staging.sales_1nf is (org_id, order_no, product_name). Broken by:
--   order_date, customer_name, customer_email, customer_city: they depend on the order alone.
--   category: it depends on the product alone.
-- unit_price and quantity are fine. They describe this product on this order, the whole key.
--
-- Fix: a table for each part of the key, and one for the facts that need all of it.

CREATE TABLE staging.orders_2nf (
	org_id         text NOT NULL,
	order_no       text NOT NULL,
	order_date     date NOT NULL,
	customer_name  text NOT NULL,
	customer_email text NOT NULL,
	customer_city  text NOT NULL,
	PRIMARY KEY (org_id, order_no)
);

CREATE TABLE staging.products_2nf (
	org_id       text          NOT NULL,
	product_name text          NOT NULL,
	category     text          NOT NULL,
	-- Today's price in the catalog, a new fact about the product. What a customer paid
	-- stays on the order line.
	price        numeric(12,2) NOT NULL,
	PRIMARY KEY (org_id, product_name)
);

CREATE TABLE staging.order_items_2nf (
	org_id       text          NOT NULL,
	order_no     text          NOT NULL,
	product_name text          NOT NULL,
	line_no      integer       NOT NULL,
	unit_price   numeric(12,2) NOT NULL,
	quantity     integer       NOT NULL,
	PRIMARY KEY (org_id, order_no, product_name),
	FOREIGN KEY (org_id, order_no) REFERENCES staging.orders_2nf (org_id, order_no),
	FOREIGN KEY (org_id, product_name) REFERENCES staging.products_2nf (org_id, product_name)
);

-- DISTINCT folds the repeated rows into one per order. If two lines of one order disagreed
-- (say, on the date), two rows would be left and the primary key would refuse the second.
INSERT INTO staging.orders_2nf
SELECT DISTINCT org_id, order_no, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf;

-- DISTINCT ON keeps the first row per product. Newest order first, so that is the latest price.
INSERT INTO staging.products_2nf (org_id, product_name, category, price)
SELECT DISTINCT ON (org_id, product_name) org_id, product_name, category, unit_price
FROM staging.sales_1nf
ORDER BY org_id, product_name, order_date DESC, order_no DESC;

INSERT INTO staging.order_items_2nf (org_id, order_no, product_name, line_no, unit_price, quantity)
SELECT org_id, order_no, product_name, line_no, unit_price, quantity
FROM staging.sales_1nf;
