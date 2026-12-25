import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { setCompany } from "../src/db/client.ts";
import { callTool, rpc, type ToolResult } from "./helpers/call-tool.ts";
import { type Connection, connect } from "./helpers/connect.ts";
import {
	addCompany,
	callsFor,
	READ_CALLS,
	removeCompanies,
	TABLES,
} from "./helpers/two-companies.ts";

// The data matrix (book lesson 19.12): act as one company, and try to reach another's rows
// through every table, for both roles, and through every tool. Each "sees nothing" has a twin
// that must see something, because a check that finds nothing anywhere proves nothing.
let admin: Client;
let alice: Connection;
let bob: Connection;
const MARKS = { alice: "Alicorn", bob: "Bobcat" };
// Names of the two companies and of the demo company, which shares the tables too.
const NOT_ALICES = /bobcat|7654321|8765432|16419753|mehran|lakeview|a4 paper/i;
const NOT_BOBS = /alicorn|1234567|2345678|3580245|mehran|lakeview|a4 paper/i;

const open = async (connectionString: string) => {
	const client = new Client({ connectionString });
	client.on("error", () => {});
	await client.connect();
	return client;
};
beforeAll(async () => {
	[alice, bob, admin] = await Promise.all([connect(), connect(), open(env.TEST_ADMIN_URL)]);
	await addCompany(admin, { orgId: alice.orgId, mark: MARKS.alice, prices: [1234567, 2345678] });
	await addCompany(admin, { orgId: bob.orgId, mark: MARKS.bob, prices: [7654321, 8765432] });
});
afterAll(async () => {
	await removeCompanies(admin, [alice.orgId, bob.orgId]);
	await admin.end();
});

/** What the connector may do. The owner may do everything, within the policies. */
const CONNECTOR_READS = [...TABLES.slice(0, 5), "staging.flat_sales"];
const CONNECTOR_WRITES = ["orders", "order_items"];

describe.each([
	["connector", () => env.HYPERDRIVE.connectionString, CONNECTOR_READS, CONNECTOR_WRITES],
	["owner", () => env.TEST_OWNER_URL, TABLES, TABLES],
])("the database, as the %s", (_role, url, reads, writes) => {
	let db: Client;
	beforeAll(async () => {
		db = await open(url());
	});
	afterAll(() => db.end());

	/** Runs one statement as a company, or as none, and undoes it. */
	async function as(orgId: string | null, sql: string, params: unknown[] = []) {
		await db.query("BEGIN");
		try {
			if (orgId) await setCompany(db, orgId);
			return await db.query<Record<string, unknown>>(sql, params);
		} finally {
			await db.query("ROLLBACK");
		}
	}
	/** Adds a copy of Alice's first row, with the company changed to `orgId`. */
	const copyRowTo = (table: string, orgId: string) =>
		as(
			alice.orgId,
			`INSERT INTO ${table} SELECT (jsonb_populate_record(t, jsonb_build_object('org_id', $2::text))).*
			 FROM ${table} AS t WHERE org_id = $1 LIMIT 1`,
			[alice.orgId, orgId],
		);

	it.each(reads)("%s shows a company its own rows, and nobody else's", async (table) => {
		for (const { orgId } of [alice, bob]) {
			const { rows } = await as(
				orgId,
				`SELECT org_id, count(*)::int AS n FROM ${table} GROUP BY 1`,
			);
			expect(rows).toEqual([{ org_id: orgId, n: expect.any(Number) }]);
		}
	});

	it.each(reads)("%s shows nothing when no company is set", async (table) => {
		expect((await as(null, `SELECT * FROM ${table}`)).rows).toEqual([]);
	});

	it.each(writes)("%s refuses a new row for another company", async (table) => {
		await expect(copyRowTo(table, bob.orgId)).rejects.toThrow(/violates row-level security/);
		// The same copy for Alice herself passes the policy, and only then meets the primary key.
		await expect(copyRowTo(table, alice.orgId)).rejects.toMatchObject({ code: "23505" });
	});

	it.each(TABLES)("%s can't be emptied with TRUNCATE", async (table) => {
		await expect(as(alice.orgId, `TRUNCATE ${table} CASCADE`)).rejects.toThrow(/permission denied/);
	});

	it("forgets the company when the transaction ends, 100 times in turn", async () => {
		for (let i = 0; i < 100; i++) {
			const { orgId } = i % 2 ? alice : bob;
			expect((await as(orgId, "SELECT DISTINCT org_id FROM orders")).rows).toEqual([
				{ org_id: orgId },
			]);
			expect((await db.query("SELECT FROM orders")).rowCount).toBe(0);
		}
	});

	if (_role === "owner") {
		it.each(TABLES)("%s can't be changed or deleted for another company", async (table) => {
			const change = (whose: string) =>
				as(alice.orgId, `UPDATE ${table} SET org_id = org_id WHERE org_id = $1`, [whose]);
			expect((await change(bob.orgId)).rowCount).toBe(0);
			expect((await change(alice.orgId)).rowCount).toBeGreaterThan(0);
			const removed = await as(alice.orgId, `DELETE FROM ${table} WHERE org_id = $1`, [bob.orgId]);
			expect(removed.rowCount).toBe(0);
			await expect(
				as(alice.orgId, `UPDATE ${table} SET org_id = $2 WHERE org_id = $1`, [
					alice.orgId,
					bob.orgId,
				]),
			).rejects.toThrow(/violates row-level security/);
		});
	}
});

describe("the tools", () => {
	const text = (result: ToolResult) => JSON.stringify(result);

	it("are all in this matrix", async () => {
		const { tools } = await rpc<{ tools: { name: string }[] }>(alice, "tools/list");
		const covered = new Set([
			...[...READ_CALLS, ...callsFor("x")].map(([name]) => name),
			"list_company_members",
		]);
		expect([...covered].sort()).toEqual(tools.map((t) => t.name).sort());
	});

	it.each(READ_CALLS)("%s %j gives each company its own answer", async (name, args) => {
		const [hers, his] = await Promise.all([callTool(alice, name, args), callTool(bob, name, args)]);
		expect(text(hers)).not.toMatch(NOT_ALICES);
		expect(text(his)).not.toMatch(NOT_BOBS);
		if (name === "describe_schema") {
			// It shows counts and no names: one customer, category and product, and two orders.
			for (const { structuredContent } of [hers, his]) {
				const { tables } = structuredContent as { tables: { rows: number }[] };
				expect(tables.map((t) => t.rows)).toEqual([1, 1, 1, 2, 2]);
			}
		} else {
			// Months and totals have no name in them, so there the company's own amounts must show.
			expect(text(hers)).toMatch(/alicorn|1234567|3580245/i);
			expect(text(his)).toMatch(/bobcat|7654321|16419753/i);
		}
	});

	it("list_company_members shows each admin only their own company", async () => {
		const result = await callTool(alice, "list_company_members");
		expect(text(result)).toContain(alice.email);
		expect(text(result)).not.toContain(bob.email);
	});

	it.each(callsFor(MARKS.bob))(
		"%s %j answers as if the other company's things don't exist",
		async (name, args) => {
			// The same question about a name that nobody has must get the same words back.
			const reword = (from: string, to: string, s: string) =>
				s.replaceAll(from, to).replaceAll(from.toLowerCase(), to.toLowerCase());
			const nobodys = JSON.parse(reword(MARKS.bob, "Nobody", JSON.stringify(args))) as typeof args;
			const [his, none] = await Promise.all([
				callTool(alice, name, args),
				callTool(alice, name, nobodys),
			]);
			expect(reword(MARKS.bob, "Nobody", text(his))).toBe(text(none));
			// Bob himself does find them, so the names in the question are right.
			if (name === "list_orders") {
				expect(text(await callTool(bob, name, args))).toContain("Bobcat-1");
			}
		},
	);

	it("create_order adds to the caller's company only", async () => {
		const [, args] = callsFor(MARKS.alice)[2] ?? [];
		const before = await callTool(bob, "list_orders");
		const saved = await callTool(alice, "create_order", args);
		expect(saved.structuredContent).toMatchObject({ orderNo: "SO-1001", customer: "Alicorn Shop" });
		expect(await callTool(bob, "list_orders")).toEqual(before);
		await admin.query("DELETE FROM orders WHERE org_id = $1 AND order_no = 'SO-1001'", [
			alice.orgId,
		]);
	});

	it("keep 20 pairs of simultaneous calls apart", async () => {
		await Promise.all(
			Array.from({ length: 20 }, async () => {
				const [hers, his] = await Promise.all([
					callTool(alice, "list_orders"),
					callTool(bob, "list_orders"),
				]);
				expect(text(hers)).toContain("Alicorn-1");
				expect(text(hers)).not.toMatch(NOT_ALICES);
				expect(text(his)).toContain("Bobcat-1");
				expect(text(his)).not.toMatch(NOT_BOBS);
			}),
		);
	});
});
