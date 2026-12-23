import type { Client } from "pg";

/** The made-up company that the migrations load the sample sales into. */
export const DEMO_ORG_ID = "org_demo";

// Every statement reads only the demo company ($1) and writes only the new one ($2).
// IDs are new for each company, so rows are matched by what people know them by: a
// customer's email, a category's or product's name, and an order's number.
const COPY_STATEMENTS = [
	`INSERT INTO staging.flat_sales
		(org_id, order_no, line_no, order_date, customer_name, customer_email, customer_city,
		 product_name, category, unit_price, quantity)
	 SELECT $2, order_no, line_no, order_date, customer_name, customer_email, customer_city,
		product_name, category, unit_price, quantity
	 FROM staging.flat_sales WHERE org_id = $1`,
	`INSERT INTO customers (org_id, name, email, city)
	 SELECT $2, name, email, city FROM customers WHERE org_id = $1 ORDER BY customer_id`,
	`INSERT INTO categories (org_id, name)
	 SELECT $2, name FROM categories WHERE org_id = $1 ORDER BY category_id`,
	`INSERT INTO products (org_id, category_id, name, price)
	 SELECT $2, mine.category_id, p.name, p.price
	 FROM products AS p
	 JOIN categories AS theirs ON theirs.org_id = p.org_id AND theirs.category_id = p.category_id
	 JOIN categories AS mine ON mine.org_id = $2 AND mine.name = theirs.name
	 WHERE p.org_id = $1 ORDER BY p.product_id`,
	`INSERT INTO orders (org_id, order_no, customer_id, order_date)
	 SELECT $2, o.order_no, mine.customer_id, o.order_date
	 FROM orders AS o
	 JOIN customers AS theirs ON theirs.org_id = o.org_id AND theirs.customer_id = o.customer_id
	 JOIN customers AS mine ON mine.org_id = $2 AND mine.email = theirs.email
	 WHERE o.org_id = $1 ORDER BY o.order_id`,
	`INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
	 SELECT $2, my_order.order_id, i.line_no, my_product.product_id, i.quantity, i.unit_price
	 FROM order_items AS i
	 JOIN orders AS their_order ON their_order.org_id = i.org_id AND their_order.order_id = i.order_id
	 JOIN orders AS my_order ON my_order.org_id = $2 AND my_order.order_no = their_order.order_no
	 JOIN products AS their_product
		ON their_product.org_id = i.org_id AND their_product.product_id = i.product_id
	 JOIN products AS my_product ON my_product.org_id = $2 AND my_product.name = their_product.name
	 WHERE i.org_id = $1`,
];

/**
 * Copies the demo company's sales into another company, and returns how many orders it
 * copied. All or nothing, and only into a company that has no sales data yet, so running
 * it twice can't double anything or touch real rows.
 */
export async function seedCompany(client: Client, orgId: string): Promise<number> {
	if (!/^[A-Za-z0-9_-]{8,64}$/.test(orgId) || orgId === DEMO_ORG_ID) {
		throw new Error("Give your own company's ID, as it appears in the sign-in database");
	}
	await client.query("BEGIN");
	try {
		const { rows } = await client.query<{ used: boolean }>(
			`SELECT EXISTS (SELECT FROM customers WHERE org_id = $1)
				OR EXISTS (SELECT FROM categories WHERE org_id = $1)
				OR EXISTS (SELECT FROM staging.flat_sales WHERE org_id = $1) AS used`,
			[orgId],
		);
		if (rows[0]?.used) throw new Error("This company already has sales data. Nothing was changed.");
		for (const sql of COPY_STATEMENTS) await client.query(sql, [DEMO_ORG_ID, orgId]);
		const orders = await client.query<{ n: number }>(
			"SELECT count(*)::int AS n FROM orders WHERE org_id = $1",
			[orgId],
		);
		await client.query("COMMIT");
		return orders.rows[0]?.n ?? 0;
	} catch (error) {
		await client.query("ROLLBACK");
		throw error;
	}
}
