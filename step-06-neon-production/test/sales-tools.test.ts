import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { seedCompany } from "../scripts/seed-company.ts";
import { COMPARISON_NAMES } from "../src/db/comparisons.ts";
import { QUESTION_NAMES } from "../src/db/questions.ts";
import { callTool } from "./helpers/call-tool.ts";
import { type Connection, connect } from "./helpers/connect.ts";
import { callDirectly } from "./helpers/direct-call.ts";

// The three sales tools, called through the real Worker with real tokens, on the test
// run's own Postgres. Three companies share its tables: the demo company, Alice's (a copy
// of the demo sales) and Carol's (one odd sale of her own). Bob's company has no sales.
//
// The expected figures were worked out from the rows of 0001_flat_sales.sql by a separate
// script, not copied from these tools' answers.
let alice: Connection;
let bob: Connection;
let carol: Connection;
let db: Client;

beforeAll(async () => {
	[alice, bob, carol] = await Promise.all([connect(), connect(), connect()]);
	db = new Client({ connectionString: env.TEST_ADMIN_URL });
	db.on("error", () => {});
	await db.connect();
	await seedCompany(db, alice.orgId);
	await db.query(
		`WITH cu AS (INSERT INTO customers (org_id, name, email, city)
				VALUES ($1, 'Carol Only Customer', 'only@carol.example', 'Gwadar') RETURNING customer_id),
			c AS (INSERT INTO categories (org_id, name) VALUES ($1, 'Carol Only Category') RETURNING category_id)
		 SELECT 1`,
		[carol.orgId],
	);
	await db.query(
		`INSERT INTO products (org_id, category_id, name, price)
		 SELECT org_id, category_id, 'Carol Only Product', 10 FROM categories WHERE org_id = $1`,
		[carol.orgId],
	);
	await db.query(
		`INSERT INTO orders (org_id, order_no, customer_id, order_date)
		 SELECT org_id, 'CAROL-1', customer_id, '2026-11-15' FROM customers WHERE org_id = $1`,
		[carol.orgId],
	);
	await db.query(
		`INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
		 SELECT o.org_id, o.order_id, 1, p.product_id, 1, 9999999 FROM orders o
		 JOIN products p USING (org_id) WHERE o.org_id = $1`,
		[carol.orgId],
	);
	await db.query(
		`INSERT INTO staging.flat_sales VALUES ($1, 'CAROL-1', 1, '2026-11-15', 'Carol Only Customer',
			'only@carol.example', 'Gwadar', 'Carol Only Product', 'Carol Only Category', '9999999.00', '1')`,
		[carol.orgId],
	);
});

afterAll(async () => {
	for (const table of [
		"order_items",
		"orders",
		"products",
		"categories",
		"customers",
		"staging.flat_sales",
	]) {
		await db.query(`DELETE FROM ${table} WHERE org_id = ANY ($1)`, [[alice.orgId, carol.orgId]]);
	}
	await db.end();
});

interface Answer {
	rows: Record<string, string | number | null>[];
	moreRows: boolean;
	dataCovers: { from: string; to: string } | null;
}
async function ask(who: Connection, args: Record<string, unknown>): Promise<Answer> {
	const result = await callTool(who, "answer_business_question", args);
	expect(result.isError, result.content[0]?.text).not.toBe(true);
	return result.structuredContent as unknown as Answer;
}
const sum = (answer: Answer, key: string) =>
	answer.rows.reduce((total, row) => total + Number(row[key]), 0);

describe("answer_business_question gives the figures the spreadsheet rows add up to", () => {
	it("monthly_revenue", async () => {
		const answer = await ask(alice, { question: "monthly_revenue" });
		expect(answer.rows).toHaveLength(12);
		expect(answer.rows[0]).toEqual({
			month: "2026-11",
			orders: 13,
			revenue: 133670,
			average_order: 10282.31,
		});
		expect(answer.rows.at(-1)).toMatchObject({ month: "2025-12", orders: 10, revenue: 125640 });
		expect([sum(answer, "revenue"), sum(answer, "orders")]).toEqual([1935040, 118]);
	});

	it("top_products", async () => {
		const answer = await ask(alice, { question: "top_products", limit: 50 });
		expect(answer.rows).toHaveLength(16);
		expect(answer.rows.slice(0, 2)).toEqual([
			{ product: "A4 Paper Ream 80gsm", category: "Stationery", units: 151, revenue: 225750 },
			{ product: "Paper Towels, Pack of 12", category: "Cleaning", units: 152, revenue: 203680 },
		]);
		expect(sum(answer, "revenue")).toBe(1935040);
	});

	it("slow_products, with products that sold nothing in the period", async () => {
		const all = await ask(alice, { question: "slow_products", limit: 3 });
		expect(all.rows.map((r) => [r.product, r.units])).toEqual([
			["Glass Water Dispenser 8L", 1],
			["Cooking Oil 5L", 42],
			["Basmati Rice 5kg", 43],
		]);
		const november = await ask(alice, { question: "slow_products", from: "2026-11-01", limit: 50 });
		expect(november.rows).toHaveLength(16);
		expect(november.rows[0]).toMatchObject({ units: 0, last_sold: null });
	});

	it("revenue_by_category", async () => {
		const { rows } = await ask(alice, { question: "revenue_by_category" });
		expect(rows).toEqual([
			{ category: "Groceries", units: 360, revenue: 528340 },
			{ category: "Beverages", units: 433, revenue: 523800 },
			{ category: "Stationery", units: 571, revenue: 505180 },
			{ category: "Cleaning", units: 383, revenue: 371320 },
			{ category: "Kitchenware", units: 1, revenue: 6400 },
		]);
	});

	it("revenue_by_city, with Mehran Traders wholly in Lahore", async () => {
		const answer = await ask(alice, { question: "revenue_by_city" });
		expect(answer.rows.slice(0, 3)).toEqual([
			expect.objectContaining({ city: "Lahore", orders: 32, revenue: 465930 }),
			expect.objectContaining({ city: "Islamabad", orders: 24, revenue: 437830 }),
			expect.objectContaining({ city: "Karachi", orders: 22, revenue: 296130 }),
		]);
		expect([sum(answer, "revenue"), sum(answer, "customers")]).toEqual([1935040, 14]);
	});

	it("best_customers, for all dates and for one month", async () => {
		const all = await ask(alice, { question: "best_customers", limit: 1 });
		expect(all.rows).toEqual([
			{ customer: "Lakeview School", city: "Islamabad", orders: 11, revenue: 274160 },
		]);
		// Both ends of the period count.
		const period = { from: "2026-11-01", to: "2026-11-30" };
		const november = await ask(alice, { question: "best_customers", ...period });
		expect(november.rows.slice(0, 2)).toMatchObject([
			{ customer: "Multan Fresh Foods", orders: 3, revenue: 33990 },
			{ customer: "Chai Junction Cafe", orders: 1, revenue: 32190 },
		]);
		expect(sum(november, "revenue")).toBe(133670);
	});

	it("repeat_customers", async () => {
		const { rows } = await ask(alice, { question: "repeat_customers", limit: 50 });
		expect(rows).toHaveLength(13);
		expect(rows[0]).toMatchObject({ customer: "Karachi Corner Mart", orders: 15 });
		expect(rows.map((r) => r.customer)).not.toContain("Sialkot Sports Club");
	});

	it("lapsed_customers", async () => {
		const { rows } = await ask(alice, { question: "lapsed_customers", limit: 3 });
		expect(rows.map((r) => [r.customer, r.last_order, r.orders])).toEqual([
			["Sialkot Sports Club", "2026-08-19", 1],
			["Indus Guest House", "2026-09-04", 5],
			["Crescent Book House", "2026-09-08", 7],
		]);
	});

	it("largest_orders", async () => {
		const { rows } = await ask(alice, { question: "largest_orders", limit: 3 });
		expect(rows.map((r) => [r.order_no, r.total])).toEqual([
			["SO-1081", 69120],
			["SO-1027", 57400],
			["SO-1053", 51470],
		]);
	});

	it("price_changes", async () => {
		const { rows } = await ask(alice, { question: "price_changes" });
		expect(rows).toEqual([
			{ product: "Black Tea 1kg", lowest_price: 1980, highest_price: 2150, price_today: 2150 },
			{ product: "Basmati Rice 5kg", lowest_price: 2100, highest_price: 2250, price_today: 2250 },
			{
				product: "A4 Paper Ream 80gsm",
				lowest_price: 1450,
				highest_price: 1550,
				price_today: 1550,
			},
		]);
	});
});

describe("get_sales_summary", () => {
	const summary = async (who: Connection, args: Record<string, unknown>) => {
		const result = await callTool(who, "get_sales_summary", args);
		expect(result.isError, result.content[0]?.text).not.toBe(true);
		return result.structuredContent as unknown as Answer & {
			total: { orders: number; units: number; revenue: number };
		};
	};

	it.each([
		["month", 12],
		["product", 16],
		["customer", 14],
	])("by %s adds up to the whole year", async (groupBy, rows) => {
		const answer = await summary(alice, { groupBy, limit: 50 });
		expect(answer.rows).toHaveLength(rows);
		expect(sum(answer, "revenue")).toBe(1935040);
		expect(answer.total).toMatchObject({ orders: 118, revenue: 1935040 });
	});

	it("keeps the full total when the limit leaves rows out", async () => {
		const answer = await summary(alice, { groupBy: "product", limit: 1 });
		expect(answer.rows).toEqual([
			{ product: "A4 Paper Ream 80gsm", category: "Stationery", units: 151, revenue: 225750 },
		]);
		expect(answer.moreRows).toBe(true);
		expect(answer.total.revenue).toBe(1935040);
	});

	it("covers only the dates asked for", async () => {
		const answer = await summary(alice, { groupBy: "month", from: "2026-11-01", to: "2026-11-30" });
		expect(answer.rows).toEqual([
			{ month: "2026-11", orders: 13, revenue: 133670, average_order: 10282.31 },
		]);
		expect(answer.total).toMatchObject({ orders: 13, revenue: 133670 });
	});

	it.each(["month", "product", "customer"])("by %s keeps companies apart", async (groupBy) => {
		expect(JSON.stringify(await summary(alice, { groupBy, limit: 50 }))).not.toMatch(
			/carol|gwadar|9999999/i,
		);
		expect((await summary(carol, { groupBy })).total).toEqual({
			orders: 1,
			units: 1,
			revenue: 9999999,
		});
		expect(await summary(bob, { groupBy })).toMatchObject({
			rows: [],
			total: { orders: 0, units: 0, revenue: 0 },
		});
	});
});

describe("compare_designs", () => {
	it("shows the money the spreadsheet loses and the customer it splits in two", async () => {
		const { structuredContent, content } = await callTool(alice, "compare_designs", {
			question: "best_customers",
		});
		expect(structuredContent).toMatchObject({
			// The four list cells hold 110,310 that the spreadsheet can't add up.
			totals: { flat: 1824730, normalized: 1935040 },
			matchingRows: 10,
			anomalies: {
				repetition: { rows: 226, customers: 14 },
				listCells: { total: 4 },
				update: {
					total: 1,
					examples: [
						{
							customer: "Mehran Traders",
							cities: ["Karachi", "Lahore"],
							normalizedCity: "Lahore",
						},
					],
				},
				delete: {
					total: 2,
					examples: [
						{ kind: "customer", name: "Sialkot Sports Club", orderNo: "SO-1079" },
						{ kind: "product", name: "Glass Water Dispenser 8L", orderNo: "SO-1079" },
					],
				},
			},
		});
		const { differences } = structuredContent as {
			differences: { total: number; examples: unknown[] };
		};
		expect(differences.total).toBe(5);
		expect(differences.examples).toContainEqual({
			label: "Mehran Traders, Karachi",
			flat: 84130,
			normalized: null,
		});
		expect(differences.examples).toContainEqual({
			label: "Mehran Traders, Lahore",
			flat: 43770,
			normalized: 127900,
		});
		expect(content[0]?.text).toContain("Update anomaly: Mehran Traders is in Karachi and Lahore");
	});
});

describe("every company sees only its own sales", () => {
	it.each(QUESTION_NAMES)("%s gives a company with no sales nothing", async (question) => {
		const answer = await ask(bob, { question, limit: 50 });
		expect(answer.rows).toEqual([]);
		expect(answer.dataCovers).toBeNull();
	});

	it.each(QUESTION_NAMES)("%s never shows Carol's sales to Alice", async (question) => {
		const answer = await ask(alice, { question, limit: 50 });
		expect(answer.rows.length).toBeGreaterThan(0);
		expect(JSON.stringify(answer)).not.toMatch(/carol|gwadar|9999999/i);
	});

	it("shows Carol her one sale and nothing else", async () => {
		const { rows } = await ask(carol, { question: "best_customers" });
		expect(rows).toEqual([
			{ customer: "Carol Only Customer", city: "Gwadar", orders: 1, revenue: 9999999 },
		]);
	});

	it.each(COMPARISON_NAMES)("compare_designs %s keeps companies apart", async (question) => {
		const forAlice = await callTool(alice, "compare_designs", { question });
		expect(forAlice.structuredContent).toMatchObject({ totals: { normalized: 1935040 } });
		expect(JSON.stringify(forAlice)).not.toMatch(/carol|gwadar|9999999/i);

		const forBob = await callTool(bob, "compare_designs", { question });
		expect(forBob.structuredContent).toMatchObject({
			totals: { flat: 0, normalized: 0 },
			differences: { total: 0 },
			anomalies: { listCells: { total: 0 }, update: { total: 0 }, delete: { total: 0 } },
		});
		expect(forBob.content[0]?.text).toContain("no spreadsheet data");
	});

	it("describe_schema counts only the caller's rows", async () => {
		const counts = async (who: Connection) => {
			const { structuredContent } = await callTool(who, "describe_schema");
			const { tables } = structuredContent as { tables: { name: string; rows: number }[] };
			return tables.map((t) => t.rows);
		};
		expect(await counts(alice)).toEqual([14, 5, 16, 118, 232]);
		expect(await counts(carol)).toEqual([1, 1, 1, 1, 1]);
		expect(await counts(bob)).toEqual([0, 0, 0, 0, 0]);
	});
});

describe("inputs", () => {
	it.each([
		["SQL in place of a question", { question: "SELECT * FROM customers" }],
		["a date that doesn't exist", { question: "monthly_revenue", from: "2026-02-30" }],
		["SQL in a date", { question: "monthly_revenue", from: "2026-01-01'; DROP TABLE orders;--" }],
		[
			"dates the wrong way round",
			{ question: "monthly_revenue", from: "2026-05-01", to: "2026-04-01" },
		],
		["too many rows", { question: "monthly_revenue", limit: 51 }],
	])("refuses %s", async (_what, args) => {
		expect((await callTool(alice, "answer_business_question", args)).isError).toBe(true);
	});

	it("ignores an org_id the model makes up", async () => {
		const result = await callTool(bob, "answer_business_question", {
			question: "best_customers",
			org_id: alice.orgId,
		});
		expect(JSON.stringify(result.structuredContent ?? {})).not.toContain("Mehran");
	});

	it("says when the limit left rows out", async () => {
		const some = await ask(alice, { question: "top_products", limit: 3 });
		expect([some.rows.length, some.moreRows]).toEqual([3, true]);
		const all = await ask(alice, { question: "top_products", limit: 16 });
		expect([all.rows.length, all.moreRows]).toEqual([16, false]);
	});
});

describe("describe_schema", () => {
	it("describes the five tables and their keys, and nothing else", async () => {
		const { structuredContent } = await callTool(alice, "describe_schema");
		const { tables } = structuredContent as { tables: Record<string, unknown>[] };
		expect(tables.map((t) => t.name)).toEqual([
			"customers",
			"categories",
			"products",
			"orders",
			"order_items",
		]);
		expect(tables[3]).toMatchObject({
			primaryKey: ["org_id", "order_id"],
			uniqueKeys: [["org_id", "order_no"]],
			foreignKeys: [
				{
					columns: ["org_id", "customer_id"],
					references: { table: "customers", columns: ["org_id", "customer_id"] },
				},
			],
		});
	});
});

describe("when Neon can't be reached", () => {
	const nowhere = new URL(env.HYPERDRIVE.connectionString);
	nowhere.port = "1";
	it.each([
		["describe_schema", {}],
		["answer_business_question", { question: "monthly_revenue" }],
		["compare_designs", { question: "monthly_revenue" }],
		["list_orders", {}],
		["get_sales_summary", { groupBy: "month" }],
	])("%s returns an error the model can act on, without internals", async (name, args) => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		const result = await callDirectly(nowhere.href, "org-1", name, args);
		expect(result.isError).toBe(true);
		expect(result.content[0]?.text).toContain("try the same call again");
		expect(result.content[0]?.text).not.toMatch(/127\.0\.0\.1|postgres|password/);
		expect(log).toHaveBeenCalled();
		vi.restoreAllMocks();
	});
});
