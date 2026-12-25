import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { seedCompany } from "../scripts/seed-company.ts";
import { callTool } from "./helpers/call-tool.ts";
import { type Connection, connect } from "./helpers/connect.ts";

// list_orders through the real Worker. Alice has a copy of the 118 demo orders. Bob has one
// order, with the same number as one of Alice's, for a customer nobody else has.
let alice: Connection;
let bob: Connection;
let db: Client;

const addOrder = (orgId: string, orderNo: string, date: string) =>
	db.query(
		`INSERT INTO orders (org_id, order_no, customer_id, order_date)
		 SELECT org_id, $2, customer_id, $3 FROM customers WHERE org_id = $1 ORDER BY customer_id LIMIT 1`,
		[orgId, orderNo, date],
	);

beforeAll(async () => {
	[alice, bob] = await Promise.all([connect(), connect()]);
	db = new Client({ connectionString: env.TEST_ADMIN_URL });
	db.on("error", () => {});
	await db.connect();
	await seedCompany(db, alice.orgId);
	await db.query(
		"INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Bob 100% Only', 'only@bob.example', 'Gwadar')",
		[bob.orgId],
	);
	await addOrder(bob.orgId, "SO-1001", "2026-11-15");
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
		await db.query(`DELETE FROM ${table} WHERE org_id = ANY ($1)`, [[alice.orgId, bob.orgId]]);
	}
	await db.end();
});

interface Page {
	matchingOrders: number;
	orders: {
		orderNo: string;
		orderDate: string;
		customer: string;
		customerEmail: string;
		lines: number;
		units: number;
		total: number;
	}[];
	nextCursor: string | null;
}
async function list(who: Connection, args: Record<string, unknown> = {}): Promise<Page> {
	const result = await callTool(who, "list_orders", args);
	expect(result.isError, result.content[0]?.text).not.toBe(true);
	return result.structuredContent as unknown as Page;
}
async function everyPage(who: Connection, args: Record<string, unknown>): Promise<Page["orders"]> {
	const orders: Page["orders"] = [];
	let cursor: string | null = null;
	do {
		const page: Page = await list(who, { ...args, ...(cursor && { cursor }) });
		orders.push(...page.orders);
		cursor = page.nextCursor;
	} while (cursor);
	return orders;
}

describe("paging", () => {
	it.each([7, 50])("visits every order once, newest first, %i at a time", async (limit) => {
		const orders = await everyPage(alice, { limit });
		expect(orders).toHaveLength(118);
		expect(new Set(orders.map((o) => o.orderNo)).size).toBe(118);
		const places = orders.map((o) => `${o.orderDate} ${o.orderNo}`);
		expect(places).toEqual([...places].sort().reverse());
		// The spreadsheet's revenue, so no line is lost or counted twice.
		expect(orders.reduce((sum, o) => sum + o.total, 0)).toBe(1935040);
		expect(orders.reduce((sum, o) => sum + o.lines, 0)).toBe(232);
	});

	it("gives 20 orders by default, and says how many match", async () => {
		const page = await list(alice);
		expect([page.orders.length, page.matchingOrders]).toEqual([20, 118]);
		expect(page.nextCursor).not.toBeNull();
	});

	it("has no next page when the last one is exactly full", async () => {
		const page = await list(alice, { from: "2026-11-01", to: "2026-11-30", limit: 13 });
		expect([page.orders.length, page.nextCursor]).toEqual([13, null]);
	});

	it("neither repeats nor skips an order when a new one arrives between pages", async () => {
		const first = await list(alice, { limit: 10 });
		await addOrder(alice.orgId, "NEW-1", "2026-12-20");
		try {
			const second = await list(alice, { limit: 10, cursor: first.nextCursor });
			const expected = (await everyPage(alice, { limit: 50 }))
				.map((o) => o.orderNo)
				.filter((no) => no !== "NEW-1");
			expect([...first.orders, ...second.orders].map((o) => o.orderNo)).toEqual(
				expected.slice(0, 20),
			);
		} finally {
			await db.query("DELETE FROM orders WHERE org_id = $1 AND order_no = 'NEW-1'", [alice.orgId]);
		}
	});

	it("explains a damaged cursor, and one used with other filters", async () => {
		const { nextCursor } = await list(alice, { limit: 5 });
		for (const args of [{ cursor: "nonsense" }, { cursor: nextCursor, customer: "Mehran" }]) {
			const result = await callTool(alice, "list_orders", args);
			expect(result.isError).toBe(true);
			expect(result.content[0]?.text).toContain("leave cursor out");
		}
	});
});

describe("filters", () => {
	it("by dates, both ends included", async () => {
		const orders = await everyPage(alice, { from: "2026-11-01", to: "2026-11-30" });
		expect(orders).toHaveLength(13);
		expect(orders.reduce((sum, o) => sum + o.total, 0)).toBe(133670);
	});

	it("by part of a customer's name, in any case, or email", async () => {
		const byName = await everyPage(alice, { customer: "mehran" });
		expect(new Set(byName.map((o) => o.customer))).toEqual(new Set(["Mehran Traders"]));
		expect(byName.reduce((sum, o) => sum + o.total, 0)).toBe(127900);
		const email = byName[0]?.customerEmail.toUpperCase();
		expect(await everyPage(alice, { customer: email })).toEqual(byName);
	});

	it("by product, keeping the whole order's total", async () => {
		const page = await list(alice, { product: "glass water dispenser" });
		expect(page.orders.map((o) => o.orderNo)).toEqual(["SO-1079"]);
		const { rows } = await db.query(
			`SELECT sum(quantity * unit_price)::float8 AS total FROM order_items JOIN orders USING (org_id, order_id)
			 WHERE org_id = $1 AND order_no = 'SO-1079'`,
			[alice.orgId],
		);
		expect(page.orders[0]?.total).toBe(rows[0]?.total);
	});

	it("treats % and _ as ordinary characters", async () => {
		expect((await list(alice, { customer: "%" })).matchingOrders).toBe(0);
		expect((await list(alice, { product: "_" })).matchingOrders).toBe(0);
		expect((await list(bob, { customer: "100%" })).matchingOrders).toBe(1);
	});

	it.each([
		["dates the wrong way round", { from: "2026-05-01", to: "2026-04-01" }],
		["more than 50 rows", { limit: 51 }],
		["an empty customer", { customer: "  " }],
	])("refuses %s", async (_what, args) => {
		expect((await callTool(alice, "list_orders", args)).isError).toBe(true);
	});
});

describe("tenant isolation", () => {
	it("shows each company only its own orders", async () => {
		expect(JSON.stringify(await everyPage(alice, { limit: 50 }))).not.toMatch(/bob|gwadar/i);
		const forBob = await list(bob);
		expect(forBob.orders).toMatchObject([{ orderNo: "SO-1001", customer: "Bob 100% Only" }]);
		expect(forBob.matchingOrders).toBe(1);
	});

	it("answers the same for another company's customer as for one that doesn't exist", async () => {
		const other = await callTool(bob, "list_orders", { customer: "Mehran" });
		const nobody = await callTool(bob, "list_orders", { customer: "Nobody At All" });
		expect(other).toEqual(nobody);
	});

	it("keeps a cursor from another company inside the caller's own orders", async () => {
		const { nextCursor } = await list(alice, { limit: 1 });
		const page = await list(bob, { cursor: nextCursor });
		expect(JSON.stringify(page.orders)).not.toContain("Mehran");
		expect(page.orders.length).toBeLessThanOrEqual(1);
	});
});

it("stays small enough for the model, even at its largest", async () => {
	const result = await callTool(alice, "list_orders", { limit: 50 });
	expect(result.content[0]?.text.length).toBeLessThan(6_000);
	expect(JSON.stringify(result.structuredContent).length).toBeLessThan(12_000);
});
