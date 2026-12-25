// The questions compare_designs can ask of both designs, each as a pair of fixed queries.
// Both return (label, revenue) and take one parameter: $1, the company from the token.

export const COMPARISON_NAMES = [
	"monthly_revenue",
	"top_products",
	"revenue_by_category",
	"revenue_by_city",
	"best_customers",
] as const;
export type ComparisonName = (typeof COMPARISON_NAMES)[number];

// The flat table keeps prices and quantities as text, because some cells hold a list such as
// "790.00; 1340.00". A total can only use the cells that hold one number, so the money in the
// others is missing from it. That is the flat design's real answer, not a mistake to fix here.
const ONE_NUMBER = String.raw`'^\d+(\.\d+)?$'`;
const flat = (label: string) => `
	SELECT ${label} AS label,
		coalesce(round(sum(
			CASE WHEN unit_price ~ ${ONE_NUMBER} AND quantity ~ ${ONE_NUMBER}
				THEN unit_price::numeric * quantity::numeric END
		), 2), 0)::float8 AS revenue
	FROM staging.flat_sales
	WHERE org_id = $1
	GROUP BY label`;

const normalized = (label: string) => `
	SELECT ${label} AS label, round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
	FROM orders AS o
	JOIN order_items AS i USING (org_id, order_id)
	JOIN customers AS cu USING (org_id, customer_id)
	JOIN products AS p USING (org_id, product_id)
	JOIN categories AS c USING (org_id, category_id)
	WHERE o.org_id = $1
	GROUP BY label`;

export const COMPARISONS: Record<ComparisonName, { flat: string; normalized: string }> = {
	monthly_revenue: {
		flat: flat("to_char(order_date, 'YYYY-MM')"),
		normalized: normalized("to_char(o.order_date, 'YYYY-MM')"),
	},
	top_products: { flat: flat("product_name"), normalized: normalized("p.name") },
	revenue_by_category: { flat: flat("category"), normalized: normalized("c.name") },
	revenue_by_city: { flat: flat("customer_city"), normalized: normalized("cu.city") },
	best_customers: {
		flat: flat("customer_name || ', ' || customer_city"),
		normalized: normalized("cu.name || ', ' || cu.city"),
	},
};

/** How often the flat table types the same facts again. */
export const REPETITION_SQL = `
	SELECT count(*)::int AS rows, count(DISTINCT customer_email)::int AS customers
	FROM staging.flat_sales WHERE org_id = $1`;

/** 1NF: rows with several products in one cell. */
export const LIST_CELLS_SQL = `
	SELECT order_no AS "orderNo", product_name AS products, unit_price AS prices, quantity AS quantities
	FROM staging.flat_sales
	WHERE org_id = $1 AND product_name LIKE '%; %'
	ORDER BY order_no, line_no`;

/** Update anomaly: customers whose rows disagree about the city, and what customers says now. */
export const CONFLICTING_CITIES_SQL = `
	SELECT f.customer_name AS customer, f.cities, cu.city AS "normalizedCity"
	FROM (
		SELECT org_id, customer_email, min(customer_name) AS customer_name,
			array_agg(DISTINCT customer_city ORDER BY customer_city) AS cities
		FROM staging.flat_sales
		WHERE org_id = $1
		GROUP BY org_id, customer_email
		HAVING count(DISTINCT customer_city) > 1
	) AS f
	LEFT JOIN customers AS cu ON cu.org_id = f.org_id AND cu.email = f.customer_email
	ORDER BY customer`;

/** Delete anomaly: customers and products that only one order mentions. */
export const ONE_ORDER_FACTS_SQL = `
	SELECT 'customer' AS kind, min(customer_name) AS name, min(order_no) AS "orderNo"
	FROM staging.flat_sales WHERE org_id = $1
	GROUP BY customer_email HAVING count(DISTINCT order_no) = 1
	UNION ALL
	SELECT 'product', item.name, min(f.order_no)
	FROM staging.flat_sales AS f
	CROSS JOIN LATERAL unnest(string_to_array(f.product_name, '; ')) AS item (name)
	WHERE f.org_id = $1
	GROUP BY item.name HAVING count(DISTINCT f.order_no) = 1
	ORDER BY kind, name`;
