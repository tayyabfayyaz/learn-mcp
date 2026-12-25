import { Client } from "pg";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	inject,
	it,
} from "vite-plus/test";
import { DEMO_ORG_ID, seedCompany } from "../../scripts/seed-company.ts";

// Checks the normalized tables on the test run's own Postgres. The expected numbers were
// worked out from the spreadsheet's data outside the database, not copied from a query.
const EXPECTED = {
	customers: 14,
	categories: 5,
	products: 16,
	orders: 118,
	order_items: 232,
	revenue: "1935040.00",
};
const TABLES = ["customers", "categories", "products", "orders", "order_items"] as const;

let client: Client;
/** The owner is held to row-level security too. This sets the company for the connection. */
const actAs = (orgId: string) =>
	client.query("SELECT set_config('app.tenant_id', $1, false)", [orgId]);

beforeAll(async () => {
	client = new Client({ connectionString: inject("databaseUrl") });
	await client.connect();
	await actAs(DEMO_ORG_ID);
});
afterAll(() => client.end());

const summary = async (orgId: string) => {
	await actAs(orgId);
	const { rows } = await client.query(
		`SELECT ${TABLES.map((t) => `(SELECT count(*)::int FROM ${t} WHERE org_id = $1) AS ${t}`).join()},
			(SELECT sum(quantity * unit_price)::text FROM order_items WHERE org_id = $1) AS revenue`,
		[orgId],
	);
	return rows[0];
};

describe("the normalized tables", () => {
	// Each test works in a transaction that is rolled back.
	beforeEach(() => client.query("BEGIN"));
	afterEach(() => client.query("ROLLBACK"));

	const insertCustomer = async (orgId: string, email = "new@shop.example") => {
		await actAs(orgId);
		return (
			await client.query(
				"INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'New Shop', $2, 'Quetta') RETURNING customer_id",
				[orgId, email],
			)
		).rows[0].customer_id;
	};

	it("hold every line and every rupee of the spreadsheet", async () => {
		expect(await summary(DEMO_ORG_ID)).toEqual(EXPECTED);
	});

	it("split a cell with three products into three lines", async () => {
		const { rows } = await client.query(
			`SELECT i.line_no, p.name, i.unit_price, i.quantity FROM order_items i
			 JOIN orders o USING (org_id, order_id) JOIN products p USING (org_id, product_id)
			 WHERE org_id = $1 AND o.order_no = 'SO-1082' ORDER BY i.line_no`,
			[DEMO_ORG_ID],
		);
		expect(rows).toEqual([
			{ line_no: 1, name: "Instant Coffee 200g", unit_price: "2350.00", quantity: 4 },
			{ line_no: 2, name: "Whiteboard Markers, Pack of 4", unit_price: "680.00", quantity: 10 },
			{ line_no: 3, name: "A4 Paper Ream 80gsm", unit_price: "1550.00", quantity: 14 },
		]);
	});

	it("fix the update anomaly: one city, changed in one row", async () => {
		const { rows } = await client.query("SELECT city FROM customers WHERE name = 'Mehran Traders'");
		expect(rows).toEqual([{ city: "Lahore" }]);
	});

	it("fix the insert anomaly: a product can exist before anyone orders it", async () => {
		const added = await client.query(
			`INSERT INTO products (org_id, category_id, name, price)
			 SELECT org_id, category_id, 'Honey 500g', 1250 FROM categories
			 WHERE org_id = $1 AND name = 'Groceries'`,
			[DEMO_ORG_ID],
		);
		expect(added.rowCount).toBe(1);
	});

	it("fix the delete anomaly: cancelling an order keeps the customer and the product", async () => {
		await client.query(
			`DELETE FROM orders WHERE customer_id =
				(SELECT customer_id FROM customers WHERE name = 'Sialkot Sports Club')`,
		);
		expect(await summary(DEMO_ORG_ID)).toMatchObject({
			orders: 117,
			order_items: 230,
			customers: 14,
			products: 16,
		});
	});

	it("keep the price at the time of the sale when the catalog price changes", async () => {
		const { rows } = await client.query(
			`SELECT DISTINCT i.unit_price, p.price FROM order_items i JOIN products p USING (org_id, product_id)
			 WHERE org_id = $1 AND p.name = 'Black Tea 1kg' ORDER BY i.unit_price`,
			[DEMO_ORG_ID],
		);
		expect(rows).toEqual([
			{ unit_price: "1980.00", price: "2150.00" },
			{ unit_price: "2150.00", price: "2150.00" },
		]);
		await client.query("UPDATE products SET price = price * 2");
		expect((await summary(DEMO_ORG_ID)).revenue).toBe(EXPECTED.revenue);
	});

	it("refuse an order that points to another company's customer", async () => {
		const customerId = await insertCustomer("org_other_company");
		await actAs(DEMO_ORG_ID);
		await expect(
			client.query(
				"INSERT INTO orders (org_id, order_no, customer_id, order_date) VALUES ($1, 'SO-9999', $2, '2026-12-01')",
				[DEMO_ORG_ID, customerId],
			),
		).rejects.toMatchObject({ code: "23503" }); // foreign_key_violation
	});

	it("put the company first in every primary, unique and foreign key", async () => {
		const { rows } = await client.query(
			`SELECT c.conrelid::regclass::text AS "table", c.conname, a.attname AS first_column
			 FROM pg_constraint c
			 JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
			 WHERE c.contype IN ('p', 'u', 'f') AND c.conrelid = ANY ($1::regclass[])`,
			[TABLES],
		);
		expect(rows).toHaveLength(14); // 5 primary keys, 5 unique, 4 foreign keys
		expect(rows.filter((row) => row.first_column !== "org_id")).toEqual([]);
	});

	it("allow the same email in two companies, but not twice in one", async () => {
		await insertCustomer("org_other_company", "noor@noorbakery.example");
		await expect(insertCustomer(DEMO_ORG_ID, "noor@noorbakery.example")).rejects.toMatchObject({
			code: "23505", // unique_violation
		});
	});

	it.each([
		["a quantity of zero", "UPDATE order_items SET quantity = 0"],
		["a negative sale price", "UPDATE order_items SET unit_price = -1"],
		["a negative catalog price", "UPDATE products SET price = -1"],
		["a blank name", "UPDATE customers SET name = ' '"],
		["an email in capitals", "UPDATE customers SET email = upper(email)"],
	])("refuse %s", async (_what, sql) => {
		await expect(client.query(sql)).rejects.toMatchObject({ code: "23514" }); // check_violation
	});
});

describe("seedCompany", () => {
	const orgId = "seed_test_company_0001";
	afterEach(async () => {
		await actAs(orgId);
		for (const table of [...TABLES].reverse().concat("staging.flat_sales" as never)) {
			await client.query(`DELETE FROM ${table} WHERE org_id = $1`, [orgId]);
		}
	});

	it("copies the sales into another company and leaves the demo company alone", async () => {
		expect(await seedCompany(client, orgId)).toBe(EXPECTED.orders);
		expect(await summary(orgId)).toEqual(EXPECTED);
		expect(await summary(DEMO_ORG_ID)).toEqual(EXPECTED);
	});

	it("refuses to run twice, so nothing is doubled", async () => {
		await seedCompany(client, orgId);
		await expect(seedCompany(client, orgId)).rejects.toThrow(/already has sales data/);
		expect(await summary(orgId)).toEqual(EXPECTED);
	});

	it("refuses the demo company and anything that isn't an ID", async () => {
		await expect(seedCompany(client, DEMO_ORG_ID)).rejects.toThrow(/your own company/);
		await expect(seedCompany(client, "")).rejects.toThrow(/your own company/);
	});
});
