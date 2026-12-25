-- 0006: an index in the exact order that list_orders reads.
--
-- list_orders goes through a company's orders by date and then by order number, and each page
-- starts where the last one stopped. With this index Postgres jumps straight to that place, so
-- page 100 costs the same as page 1. It also does everything orders_by_date did.

CREATE INDEX orders_by_date_and_number ON orders (org_id, order_date, order_no);
DROP INDEX orders_by_date;
