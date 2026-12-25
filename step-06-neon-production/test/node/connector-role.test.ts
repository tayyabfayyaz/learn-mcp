import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vite-plus/test";
import { setCompany } from "../../src/db/client.ts";
import { CONNECTOR_ROLE, connectorProblems } from "../../scripts/check-roles.ts";

// The role the Worker signs in as, checked on the test run's own Postgres after the real
// migrations. `npm run db:check` runs the same check on a Neon branch.
let owner: Client;
let admin: Client;
let connector: Client;
beforeAll(async () => {
	const adminUrl = new URL(inject("adminDatabaseUrl"));
	adminUrl.pathname = new URL(inject("databaseUrl")).pathname;
	owner = new Client({ connectionString: inject("databaseUrl") });
	admin = new Client({ connectionString: adminUrl.href });
	connector = new Client({ connectionString: inject("connectorUrl") });
	await Promise.all([owner.connect(), admin.connect(), connector.connect()]);
});
afterAll(() => Promise.all([owner.end(), admin.end(), connector.end()]));

/** Runs `sql` as the admin, returns what the check then finds, and undoes it. */
async function problemsAfter(sql: string): Promise<string[]> {
	await admin.query("BEGIN");
	try {
		await admin.query(sql);
		return await connectorProblems(admin);
	} finally {
		await admin.query("ROLLBACK");
	}
}

describe("the connector role", () => {
	it("has no BYPASSRLS, so no policy can be skipped", async () => {
		const { rows } = await owner.query("SELECT rolbypassrls FROM pg_roles WHERE rolname = $1", [
			CONNECTOR_ROLE,
		]);
		expect(rows).toEqual([{ rolbypassrls: false }]);
	});

	it("has exactly the rights the tools need", async () => {
		expect(await connectorProblems(owner)).toEqual([]);
	});

	it.each([
		["ALTER ROLE stockroom_connector BYPASSRLS", /BYPASSRLS/],
		["GRANT TRUNCATE ON orders TO stockroom_connector", /TRUNCATE on public\.orders/],
		["GRANT UPDATE ON products TO PUBLIC", /UPDATE on public\.products/],
		["GRANT CREATE ON SCHEMA public TO stockroom_connector", /can create in public/],
		["GRANT pg_read_all_data TO stockroom_connector", /rights of pg_read_all_data/],
	])("fails the check after %s", async (sql, problem) => {
		expect((await problemsAfter(sql)).join("\n")).toMatch(problem);
	});

	it.each([
		"CREATE TABLE oops (id integer)",
		"ALTER TABLE orders ADD COLUMN oops text",
		"DROP TABLE order_items",
		"UPDATE products SET price = 0",
		"DELETE FROM orders",
		"TRUNCATE order_items",
		"SELECT * FROM staging.orders_2nf",
		"SELECT * FROM schema_migrations",
	])("is refused: %s", async (sql) => {
		await expect(connector.query(sql)).rejects.toMatchObject({ code: "42501" }); // no privilege
	});

	it("can add an order", async () => {
		await connector.query("BEGIN");
		await setCompany(connector, "org_demo");
		const { rowCount } = await connector.query(
			`INSERT INTO orders (org_id, order_no, customer_id, order_date)
			 SELECT org_id, 'TEST-1', customer_id, '2026-12-01' FROM customers
			 WHERE org_id = 'org_demo' LIMIT 1`,
		);
		await connector.query("ROLLBACK");
		expect(rowCount).toBe(1);
	});
});
