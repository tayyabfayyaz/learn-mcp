// The ten business questions, each with the one SQL query that answers it.
//
// The model picks a question by name and may give dates and a limit. It never sends SQL.
// Every query takes the same four parameters, in this order:
//   $1 the company, from the verified token   $2 first day, or null
//   $3 last day, or null                      $4 how many rows
//
// Every table is matched on org_id, in the WHERE clause or in USING (org_id, ...), so a
// row of another company can't join in. Totals use order_items.unit_price, the price at
// the time of the sale, and never products.price, which is today's.

export const QUESTION_NAMES = [
	"monthly_revenue",
	"top_products",
	"slow_products",
	"revenue_by_category",
	"revenue_by_city",
	"best_customers",
	"repeat_customers",
	"lapsed_customers",
	"largest_orders",
	"price_changes",
] as const;
export type QuestionName = (typeof QUESTION_NAMES)[number];

interface Question {
	/** What the answer shows, in words the model can repeat to the user. */
	answers: string;
	sql: string;
}

/** Orders of one company within the dates. A null date means no limit on that side. */
export const IN_PERIOD = `o.org_id = $1
	AND ($2::date IS NULL OR o.order_date >= $2::date)
	AND ($3::date IS NULL OR o.order_date <= $3::date)`;

/** float8 so the numbers reach the model as numbers; rounding keeps them to two decimals. */
const REVENUE = "round(sum(i.quantity * i.unit_price), 2)::float8";

/** The whole period in one row, for get_sales_summary. It takes only $1, $2 and $3. */
export const SALES_TOTAL_SQL = `
	SELECT count(DISTINCT o.order_id)::int AS orders, coalesce(sum(i.quantity), 0)::int AS units,
		coalesce(${REVENUE}, 0) AS revenue
	FROM orders AS o
	JOIN order_items AS i USING (org_id, order_id)
	WHERE ${IN_PERIOD}`;

export const QUESTIONS: Record<QuestionName, Question> = {
	monthly_revenue: {
		answers: "Orders, revenue and average order value for each month, newest month first",
		sql: `SELECT to_char(o.order_date, 'YYYY-MM') AS month,
				count(DISTINCT o.order_id)::int AS orders,
				${REVENUE} AS revenue,
				round(sum(i.quantity * i.unit_price) / count(DISTINCT o.order_id), 2)::float8 AS average_order
			FROM orders AS o
			JOIN order_items AS i USING (org_id, order_id)
			WHERE ${IN_PERIOD}
			GROUP BY month
			ORDER BY month DESC
			LIMIT $4`,
	},
	top_products: {
		answers: "Products that brought in the most revenue",
		sql: `SELECT p.name AS product, c.name AS category,
				sum(i.quantity)::int AS units, ${REVENUE} AS revenue
			FROM orders AS o
			JOIN order_items AS i USING (org_id, order_id)
			JOIN products AS p USING (org_id, product_id)
			JOIN categories AS c USING (org_id, category_id)
			WHERE ${IN_PERIOD}
			GROUP BY p.product_id, p.name, c.name
			ORDER BY revenue DESC, product
			LIMIT $4`,
	},
	slow_products: {
		answers: "Products that sold the fewest units, including ones that sold none",
		// Starts from products, not orders, so a product with no sales still shows up.
		sql: `SELECT p.name AS product, coalesce(sum(s.quantity), 0)::int AS units,
				max(s.order_date)::text AS last_sold
			FROM products AS p
			LEFT JOIN (
				SELECT i.product_id, i.quantity, o.order_date
				FROM orders AS o
				JOIN order_items AS i USING (org_id, order_id)
				WHERE ${IN_PERIOD}
			) AS s ON s.product_id = p.product_id
			WHERE p.org_id = $1
			GROUP BY p.product_id, p.name
			ORDER BY units, product
			LIMIT $4`,
	},
	revenue_by_category: {
		answers: "Units and revenue for each product category",
		sql: `SELECT c.name AS category, sum(i.quantity)::int AS units, ${REVENUE} AS revenue
			FROM orders AS o
			JOIN order_items AS i USING (org_id, order_id)
			JOIN products AS p USING (org_id, product_id)
			JOIN categories AS c USING (org_id, category_id)
			WHERE ${IN_PERIOD}
			GROUP BY c.category_id, c.name
			ORDER BY revenue DESC, category
			LIMIT $4`,
	},
	revenue_by_city: {
		answers: "Customers, orders and revenue for each city, by the customer's current city",
		sql: `SELECT cu.city, count(DISTINCT cu.customer_id)::int AS customers,
				count(DISTINCT o.order_id)::int AS orders, ${REVENUE} AS revenue
			FROM orders AS o
			JOIN order_items AS i USING (org_id, order_id)
			JOIN customers AS cu USING (org_id, customer_id)
			WHERE ${IN_PERIOD}
			GROUP BY cu.city
			ORDER BY revenue DESC, city
			LIMIT $4`,
	},
	best_customers: {
		answers: "Customers who spent the most",
		sql: `SELECT cu.name AS customer, cu.city,
				count(DISTINCT o.order_id)::int AS orders, ${REVENUE} AS revenue
			FROM orders AS o
			JOIN order_items AS i USING (org_id, order_id)
			JOIN customers AS cu USING (org_id, customer_id)
			WHERE ${IN_PERIOD}
			GROUP BY cu.customer_id, cu.name, cu.city
			ORDER BY revenue DESC, customer
			LIMIT $4`,
	},
	repeat_customers: {
		answers: "Customers with two or more orders, the most frequent first",
		sql: `SELECT cu.name AS customer, count(*)::int AS orders,
				min(o.order_date)::text AS first_order, max(o.order_date)::text AS last_order
			FROM orders AS o
			JOIN customers AS cu USING (org_id, customer_id)
			WHERE ${IN_PERIOD}
			GROUP BY cu.customer_id, cu.name
			HAVING count(*) >= 2
			ORDER BY orders DESC, customer
			LIMIT $4`,
	},
	lapsed_customers: {
		answers: "Customers whose last order in the period is the oldest, the longest silent first",
		sql: `SELECT cu.name AS customer, cu.email, max(o.order_date)::text AS last_order,
				count(*)::int AS orders
			FROM orders AS o
			JOIN customers AS cu USING (org_id, customer_id)
			WHERE ${IN_PERIOD}
			GROUP BY cu.customer_id, cu.name, cu.email
			ORDER BY last_order, customer
			LIMIT $4`,
	},
	largest_orders: {
		answers: "Single orders with the highest total",
		sql: `SELECT o.order_no, o.order_date::text AS order_date, cu.name AS customer,
				count(*)::int AS lines, ${REVENUE} AS total
			FROM orders AS o
			JOIN order_items AS i USING (org_id, order_id)
			JOIN customers AS cu USING (org_id, customer_id)
			WHERE ${IN_PERIOD}
			GROUP BY o.order_id, o.order_no, o.order_date, cu.name
			ORDER BY total DESC, order_no
			LIMIT $4`,
	},
	price_changes: {
		answers: "Products sold at more than one price, with the lowest, highest and today's price",
		sql: `SELECT p.name AS product, min(i.unit_price)::float8 AS lowest_price,
				max(i.unit_price)::float8 AS highest_price, p.price::float8 AS price_today
			FROM orders AS o
			JOIN order_items AS i USING (org_id, order_id)
			JOIN products AS p USING (org_id, product_id)
			WHERE ${IN_PERIOD}
			GROUP BY p.product_id, p.name, p.price
			HAVING count(DISTINCT i.unit_price) > 1
			ORDER BY max(i.unit_price) - min(i.unit_price) DESC, product
			LIMIT $4`,
	},
};
