import type { Client } from "pg";
import { setCompany } from "../src/db/client.ts";

/** The made-up company that the migrations load the sample sales into. */
export const DEMO_ORG_ID = "org_demo";

// Row-level security shows one company at a time, so no single statement can copy from one to
// the other. Each table is read as the demo company ($1), and then written as the new one ($1)
// from those rows ($2). Every statement still names its company: on Neon the owner skips the
// policies, and there this filter is the only thing that keeps other companies' rows out.
//
// IDs are new for each company, so rows are matched by what people know them by: a
// customer's email, a category's or product's name, and an order's number.
const COPIES = [
	{
		read: `SELECT order_no, line_no, order_date::text, customer_name, customer_email, customer_city,
				product_name, category, unit_price, quantity
			FROM staging.flat_sales WHERE org_id = $1`,
		write: `INSERT INTO staging.flat_sales
				(org_id, order_no, line_no, order_date, customer_name, customer_email, customer_city,
				 product_name, category, unit_price, quantity)
			SELECT $1, order_no, line_no, order_date, customer_name, customer_email, customer_city,
				product_name, category, unit_price, quantity
			FROM jsonb_to_recordset($2) AS d (order_no text, line_no integer, order_date date,
				customer_name text, customer_email text, customer_city text, product_name text,
				category text, unit_price text, quantity text)`,
	},
	{
		read: "SELECT name, email, city FROM customers WHERE org_id = $1 ORDER BY customer_id",
		write: `INSERT INTO customers (org_id, name, email, city)
			SELECT $1, name, email, city
			FROM jsonb_to_recordset($2) AS d (name text, email text, city text)`,
	},
	{
		read: "SELECT name FROM categories WHERE org_id = $1 ORDER BY category_id",
		write: `INSERT INTO categories (org_id, name)
			SELECT $1, name FROM jsonb_to_recordset($2) AS d (name text)`,
	},
	{
		read: `SELECT p.name, p.price, c.name AS category
			FROM products AS p JOIN categories AS c USING (org_id, category_id)
			WHERE p.org_id = $1 ORDER BY p.product_id`,
		write: `INSERT INTO products (org_id, category_id, name, price)
			SELECT $1, c.category_id, d.name, d.price
			FROM jsonb_to_recordset($2) AS d (name text, price numeric, category text)
			JOIN categories AS c ON c.org_id = $1 AND c.name = d.category`,
	},
	{
		read: `SELECT o.order_no, o.order_date::text, c.email
			FROM orders AS o JOIN customers AS c USING (org_id, customer_id)
			WHERE o.org_id = $1 ORDER BY o.order_id`,
		write: `INSERT INTO orders (org_id, order_no, customer_id, order_date)
			SELECT $1, d.order_no, c.customer_id, d.order_date
			FROM jsonb_to_recordset($2) AS d (order_no text, order_date date, email text)
			JOIN customers AS c ON c.org_id = $1 AND c.email = d.email`,
	},
	{
		read: `SELECT o.order_no, i.line_no, p.name AS product, i.quantity, i.unit_price
			FROM order_items AS i
			JOIN orders AS o USING (org_id, order_id)
			JOIN products AS p USING (org_id, product_id)
			WHERE i.org_id = $1`,
		write: `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
			SELECT $1, o.order_id, d.line_no, p.product_id, d.quantity, d.unit_price
			FROM jsonb_to_recordset($2)
				AS d (order_no text, line_no integer, product text, quantity integer, unit_price numeric)
			JOIN orders AS o ON o.org_id = $1 AND o.order_no = d.order_no
			JOIN products AS p ON p.org_id = $1 AND p.name = d.product`,
	},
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
		await setCompany(client, DEMO_ORG_ID);
		const tables: Record<string, unknown>[][] = [];
		for (const { read } of COPIES) tables.push((await client.query(read, [DEMO_ORG_ID])).rows);

		await setCompany(client, orgId);
		const { rows } = await client.query<{ used: boolean }>(
			`SELECT EXISTS (SELECT FROM customers WHERE org_id = $1)
				OR EXISTS (SELECT FROM categories WHERE org_id = $1)
				OR EXISTS (SELECT FROM staging.flat_sales WHERE org_id = $1) AS used`,
			[orgId],
		);
		if (rows[0]?.used) throw new Error("This company already has sales data. Nothing was changed.");
		let orders = 0;
		for (const [i, { write }] of COPIES.entries()) {
			const demo = tables[i] ?? [];
			const { rowCount } = await client.query(write, [orgId, JSON.stringify(demo)]);
			// A row that found no match would be left out without an error.
			if (rowCount !== demo.length)
				throw new Error("Not every row was copied. Nothing was changed.");
			if (write.startsWith("INSERT INTO orders ")) orders = demo.length;
		}
		await client.query("COMMIT");
		return orders;
	} catch (error) {
		await client.query("ROLLBACK");
		throw error;
	}
}
