import { IN_PERIOD } from "./questions.ts";

// The queries behind list_orders. Both take the same first five parameters:
//   $1 the company, from the verified token   $2 first day, or null   $3 last day, or null
//   $4 part of a customer's name or email, or null   $5 part of a product's name, or null

/** strpos looks for plain text, so a % or _ in a name is only ever a character. */
const MATCHING = `${IN_PERIOD}
	AND ($4::text IS NULL OR strpos(lower(cu.name), lower($4)) > 0 OR strpos(cu.email, lower($4)) > 0)
	AND ($5::text IS NULL OR EXISTS (
		SELECT FROM order_items AS wanted
		JOIN products AS p USING (org_id, product_id)
		WHERE wanted.org_id = $1 AND wanted.order_id = o.order_id
			AND strpos(lower(p.name), lower($5)) > 0
	))`;

export const COUNT_ORDERS_SQL = `
	SELECT count(*)::int AS matching
	FROM orders AS o
	JOIN customers AS cu USING (org_id, customer_id)
	WHERE ${MATCHING}`;

/**
 * One page, newest first. $6 and $7 are the date and number of the last order on the page
 * before (null for the first page), and $8 is how many rows. Starting after a known order,
 * instead of skipping N rows, means a new order can't push one onto two pages or off both.
 *
 * The page is chosen first and its lines are added up after, so only those orders are read.
 */
export const LIST_ORDERS_SQL = `
	SELECT page.order_no AS "orderNo", page.order_date::text AS "orderDate",
		page.customer, page.email AS "customerEmail", page.city,
		items.lines, items.units, items.total
	FROM (
		SELECT o.order_id, o.order_no, o.order_date, cu.name AS customer, cu.email, cu.city
		FROM orders AS o
		JOIN customers AS cu USING (org_id, customer_id)
		WHERE ${MATCHING}
			AND ($6::date IS NULL OR (o.order_date, o.order_no) < ($6::date, $7::text))
		ORDER BY o.order_date DESC, o.order_no DESC
		LIMIT $8
	) AS page
	CROSS JOIN LATERAL (
		SELECT count(*)::int AS lines, coalesce(sum(i.quantity), 0)::int AS units,
			coalesce(round(sum(i.quantity * i.unit_price), 2), 0)::float8 AS total
		FROM order_items AS i
		WHERE i.org_id = $1 AND i.order_id = page.order_id
	) AS items
	ORDER BY page.order_date DESC, page.order_no DESC`;
