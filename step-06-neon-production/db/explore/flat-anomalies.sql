-- Three problems a flat table causes. Paste one block at a time into Neon's SQL Editor,
-- on your DEV branch. Each block that changes something ends in ROLLBACK, which undoes it.

-- 1. UPDATE ANOMALY: one fact is stored in many rows, so the copies can disagree.
--    Mehran Traders moved to Lahore in May 2026. Which city are they in?
SELECT customer_city, count(*) AS rows, min(order_date) AS first_seen, max(order_date) AS last_seen
FROM staging.flat_sales
WHERE org_id = 'org_demo' AND customer_email = 'orders@mehrantraders.example'
GROUP BY customer_city
ORDER BY first_seen;

--    One order after the move still says Karachi, because someone copied an old row.
SELECT order_no, order_date, customer_city
FROM staging.flat_sales
WHERE org_id = 'org_demo' AND customer_email = 'orders@mehrantraders.example'
	AND order_date >= '2026-05-01'
ORDER BY order_date, order_no, line_no;

--    One new email address means changing this many rows. Miss one, and the copies disagree.
BEGIN;
UPDATE staging.flat_sales SET customer_email = 'hello@noorbakery.example'
WHERE org_id = 'org_demo' AND customer_email = 'noor@noorbakery.example'
RETURNING order_no, line_no;
ROLLBACK;

-- 2. INSERT ANOMALY: a fact can't be stored until something else happens.
--    A new product that nobody has ordered yet has no order number, so Postgres refuses it:
--    null value in column "order_no" ... violates not-null constraint
INSERT INTO staging.flat_sales (org_id, product_name, category, unit_price)
VALUES ('org_demo', 'Honey 500g', 'Groceries', '1250.00');

-- 3. DELETE ANOMALY: removing one fact also removes others.
--    Sialkot Sports Club cancels its only order. Afterwards the customer is gone, and so is
--    the Glass Water Dispenser, which nobody else has bought.
BEGIN;
SELECT count(*) FILTER (WHERE customer_name = 'Sialkot Sports Club') AS customer_rows,
	count(*) FILTER (WHERE product_name = 'Glass Water Dispenser 8L') AS product_rows
FROM staging.flat_sales WHERE org_id = 'org_demo';

DELETE FROM staging.flat_sales
WHERE org_id = 'org_demo' AND customer_email = 'kit@sialkotsports.example';

SELECT count(*) FILTER (WHERE customer_name = 'Sialkot Sports Club') AS customer_rows,
	count(*) FILTER (WHERE product_name = 'Glass Water Dispenser 8L') AS product_rows
FROM staging.flat_sales WHERE org_id = 'org_demo';
ROLLBACK;

-- Also: several products in one cell. Any total that reads unit_price as a number fails here.
SELECT order_no, product_name, unit_price, quantity
FROM staging.flat_sales
WHERE org_id = 'org_demo' AND product_name LIKE '%;%'
ORDER BY order_no;
