import { Client } from "pg";
import { afterAll, beforeAll, expect, inject, it } from "vite-plus/test";
import { policyProblems } from "../../scripts/check-policies.ts";

// Row-level security as the real migrations left it, and proof that the check notices each
// way to weaken it. `npm run db:check` runs the same check on a Neon branch.
let owner: Client;
let admin: Client;
beforeAll(async () => {
	const adminUrl = new URL(inject("adminDatabaseUrl"));
	adminUrl.pathname = new URL(inject("databaseUrl")).pathname;
	owner = new Client({ connectionString: inject("databaseUrl") });
	admin = new Client({ connectionString: adminUrl.href });
	await Promise.all([owner.connect(), admin.connect()]);
});
afterAll(() => Promise.all([owner.end(), admin.end()]));

it("every table with an org_id is covered, and there is no way around it", async () => {
	expect(await policyProblems(owner)).toEqual([]);
});

const view = (options: string) =>
	`CREATE VIEW totals ${options} AS SELECT * FROM orders; GRANT SELECT ON totals TO stockroom_connector`;

it.each([
	["ALTER TABLE orders NO FORCE ROW LEVEL SECURITY", /orders doesn't force/],
	["ALTER TABLE orders DISABLE ROW LEVEL SECURITY", /orders doesn't have .* enabled/],
	["ALTER POLICY own_company ON orders WITH CHECK (true)", /orders has WITH CHECK true/],
	["ALTER POLICY own_company ON orders USING (true)", /orders has USING true/],
	["ALTER POLICY own_company ON orders TO stockroom_connector", /doesn't cover every role/],
	["DROP POLICY own_company ON orders", /orders has 0 policies/],
	["CREATE POLICY loose ON orders FOR INSERT WITH CHECK (true)", /orders has 2 policies/],
	["CREATE TABLE refunds (org_id text)", /refunds doesn't have .* enabled/],
	["GRANT TRUNCATE ON orders TO stockroom_owner", /stockroom_owner may TRUNCATE public\.orders/],
	["GRANT TRUNCATE ON orders TO stockroom_connector", /connector may TRUNCATE public\.orders/],
	[
		"CREATE FUNCTION peek() RETURNS bigint LANGUAGE sql SECURITY DEFINER RETURN (SELECT count(*) FROM orders)",
		/may call peek\(\), a SECURITY DEFINER/,
	],
	[view(""), /may read public\.totals, a view that is not security_invoker/],
	[
		"CREATE MATERIALIZED VIEW totals AS SELECT * FROM orders; GRANT SELECT ON totals TO stockroom_connector",
		/may read public\.totals, a materialized view/,
	],
])("the check fails after %s", async (sql, problem) => {
	await admin.query("BEGIN");
	try {
		await admin.query(sql);
		expect((await policyProblems(admin)).join("\n")).toMatch(problem);
	} finally {
		await admin.query("ROLLBACK");
	}
});

it("allows a security_invoker view, which keeps to the reader's policies", async () => {
	await admin.query("BEGIN");
	try {
		await admin.query(view("WITH (security_invoker = true)"));
		expect(await policyProblems(admin)).toEqual([]);
	} finally {
		await admin.query("ROLLBACK");
	}
});
