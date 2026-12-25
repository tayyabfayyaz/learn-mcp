import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, afterEach, expect, inject, it } from "vite-plus/test";

// Checks the first migration on the test run's own Postgres, which already ran it.
// Each test works in a transaction that is rolled back, so none sees another's changes.
// Every query names the demo company, because other test files add companies of their own.
let client: Client;
beforeAll(async () => {
	client = new Client({ connectionString: inject("databaseUrl") });
	await client.connect();
	// The owner is held to row-level security too, so set the company for this connection.
	await client.query("SELECT set_config('app.tenant_id', 'org_demo', false)");
});
afterAll(() => client.end());
beforeEach(() => client.query("BEGIN"));
afterEach(() => client.query("ROLLBACK"));

const one = async (sql: string) => (await client.query(sql)).rows[0];

it("loads a full year of sales, one row per order line", async () => {
	expect(
		await one(`SELECT count(*)::int AS rows, count(DISTINCT order_no)::int AS orders,
			count(DISTINCT date_trunc('month', order_date))::int AS months,
			min(order_date)::text >= '2025-12-01' AND max(order_date)::text <= '2026-11-30' AS in_year
			FROM staging.flat_sales WHERE org_id = 'org_demo'`),
	).toEqual({ rows: 226, orders: 118, months: 12, in_year: true });
});

it("has a few rows with several products in one cell, each with matching lists", async () => {
	const { rows } = await client.query(
		`SELECT DISTINCT cardinality(string_to_array(product_name, '; ')) AS products,
			cardinality(string_to_array(category, '; ')) AS categories,
			cardinality(string_to_array(unit_price, '; ')) AS prices,
			cardinality(string_to_array(quantity, '; ')) AS quantities, count(*)::int AS n
		 FROM staging.flat_sales WHERE org_id = 'org_demo' AND product_name LIKE '%;%' GROUP BY 1, 2, 3, 4`,
	);
	expect(rows.reduce((sum, row) => sum + row.n, 0)).toBe(4);
	for (const row of rows) {
		expect([row.categories, row.prices, row.quantities]).toEqual(Array(3).fill(row.products));
	}
});

it("shows the update anomaly: only Mehran Traders has two cities", async () => {
	const { rows } = await client.query(
		`SELECT customer_name, array_agg(DISTINCT customer_city ORDER BY customer_city) AS cities
		 FROM staging.flat_sales WHERE org_id = 'org_demo' GROUP BY customer_name HAVING count(DISTINCT customer_city) > 1`,
	);
	expect(rows).toEqual([{ customer_name: "Mehran Traders", cities: ["Karachi", "Lahore"] }]);
});

it("shows the insert anomaly: a product without an order is refused", async () => {
	await expect(
		client.query(
			"INSERT INTO staging.flat_sales (org_id, product_name, category, unit_price) VALUES ('org_demo', 'Honey 500g', 'Groceries', '1250.00')",
		),
	).rejects.toMatchObject({ code: "23502", column: "order_no" }); // not_null_violation
});

it("shows the delete anomaly: one cancelled order removes a customer and a product", async () => {
	const left = `SELECT count(*) FILTER (WHERE customer_name = 'Sialkot Sports Club')::int AS customer,
		count(*) FILTER (WHERE product_name = 'Glass Water Dispenser 8L')::int AS product
		FROM staging.flat_sales WHERE org_id = 'org_demo'`;
	expect(await one(left)).toEqual({ customer: 2, product: 1 });
	const deleted = await client.query(
		"DELETE FROM staging.flat_sales WHERE org_id = 'org_demo' AND order_no = (SELECT max(order_no) FROM staging.flat_sales WHERE org_id = 'org_demo' AND customer_name = 'Sialkot Sports Club')",
	);
	expect(deleted.rowCount).toBe(2);
	expect(await one(left)).toEqual({ customer: 0, product: 0 });
});
