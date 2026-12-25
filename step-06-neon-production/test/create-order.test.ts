import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { seedCompany } from "../scripts/seed-company.ts";
import { CommitUnknownError, createForTenant, type Database } from "../src/db/client.ts";
import { createOrder } from "../src/db/create-order.ts";
import { createOrderError } from "../src/tools/create-order.ts";
import { callTool } from "./helpers/call-tool.ts";
import { type Connection, connect } from "./helpers/connect.ts";
import { contextFor } from "./helpers/direct-call.ts";

// create_order through the real Worker, which signs in to the test Postgres as the connector.
// Alice has a copy of the demo sales. Bob has one customer and one product of his own.
const PAPER = "A4 Paper Ream 80gsm";
const TEA = "Black Tea 1kg";
let alice: Connection;
let bob: Connection;
let db: Client;
let mehran: string;

beforeAll(async () => {
	[alice, bob] = await Promise.all([connect(), connect()]);
	db = new Client({ connectionString: env.TEST_ADMIN_URL });
	db.on("error", () => {});
	await db.connect();
	await seedCompany(db, alice.orgId);
	mehran = await value("SELECT email FROM customers WHERE org_id = $1 AND name = 'Mehran Traders'");
	await db.query(
		"INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Bob Only', 'only@bob.example', 'Gwadar')",
		[bob.orgId],
	);
	await db.query("INSERT INTO categories (org_id, name) VALUES ($1, 'Bob Things')", [bob.orgId]);
	await db.query(
		"INSERT INTO products (org_id, category_id, name, price) SELECT org_id, category_id, 'Bob Widget', 7.25 FROM categories WHERE org_id = $1",
		[bob.orgId],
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
		await db.query(`DELETE FROM ${table} WHERE org_id = ANY ($1)`, [[alice.orgId, bob.orgId]]);
	}
	await db.end();
});

/** One value from the test database, read past row-level security. $1 is Alice's company unless given. */
async function value<T = string>(sql: string, params: unknown[] = [alice.orgId]): Promise<T> {
	return Object.values((await db.query<Record<string, T>>(sql, params)).rows[0] ?? {})[0] as T;
}
const orderCount = (orgId = alice.orgId) =>
	value<number>("SELECT count(*)::int FROM orders WHERE org_id = $1", [orgId]);

interface Saved {
	orderNo: string;
	orderDate: string;
	customer: string;
	lines: { product: string; quantity: number; unitPrice: number; lineTotal: number }[];
	total: number;
}
async function create(who: Connection, args: Record<string, unknown>): Promise<Saved> {
	const result = await callTool(who, "create_order", args);
	expect(result.isError, result.content[0]?.text).not.toBe(true);
	return result.structuredContent as unknown as Saved;
}
/** Calls the tool, expects a clear refusal and no new order, and returns the message. */
async function refused(who: Connection, args: Record<string, unknown>): Promise<string> {
	const before = await orderCount(who.orgId);
	const result = await callTool(who, "create_order", args);
	expect(result.isError).toBe(true);
	expect(await orderCount(who.orgId)).toBe(before);
	return result.content[0]?.text ?? "";
}

describe("a good order", () => {
	it("is saved with its lines, the next number and today's catalog prices", async () => {
		const saved = await create(alice, {
			customerEmail: ` ${mehran.toUpperCase()} `,
			items: [
				{ product: TEA, quantity: 2 },
				{ product: PAPER, quantity: 10 },
			],
			orderDate: "2026-12-01",
		});
		// Black Tea is 2,150 today and paper is 1,550 (0001_flat_sales.sql, newest sales).
		expect(saved).toEqual({
			orderNo: "SO-1119",
			orderDate: "2026-12-01",
			customer: "Mehran Traders",
			currency: "PKR",
			lines: [
				{ product: TEA, quantity: 2, unitPrice: 2150, lineTotal: 4300 },
				{ product: PAPER, quantity: 10, unitPrice: 1550, lineTotal: 15500 },
			],
			total: 19800,
		});
		const listed = await callTool(alice, "list_orders", { from: "2026-12-01", to: "2026-12-01" });
		expect(listed.structuredContent).toMatchObject({
			orders: [
				{ orderNo: "SO-1119", customer: "Mehran Traders", lines: 2, units: 12, total: 19800 },
			],
		});
	});

	it("keeps its price when the catalog price changes", async () => {
		const { orderNo } = await create(alice, {
			customerEmail: mehran,
			items: [{ product: TEA, quantity: 1 }],
		});
		await db.query("UPDATE products SET price = 9999 WHERE org_id = $1 AND name = $2", [
			alice.orgId,
			TEA,
		]);
		try {
			expect(
				await value(
					"SELECT unit_price::text FROM order_items JOIN orders USING (org_id, order_id) WHERE org_id = $1 AND order_no = $2",
					[alice.orgId, orderNo],
				),
			).toBe("2150.00");
		} finally {
			await db.query("UPDATE products SET price = 2150 WHERE org_id = $1 AND name = $2", [
				alice.orgId,
				TEA,
			]);
		}
	});

	it("is dated today in Pakistan when no date is given", async () => {
		const { orderDate } = await create(alice, {
			customerEmail: mehran,
			items: [{ product: TEA, quantity: 1 }],
		});
		const fiveHoursAhead = new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10);
		expect(orderDate).toBe(fiveHoursAhead);
	});

	it("gets its own number when eight arrive at once", async () => {
		const before = await orderCount();
		const saved = await Promise.all(
			Array.from({ length: 8 }, () =>
				create(alice, { customerEmail: mehran, items: [{ product: PAPER, quantity: 1 }] }),
			),
		);
		expect(new Set(saved.map((s) => s.orderNo)).size).toBe(8);
		expect(await orderCount()).toBe(before + 8);
	});
});

describe("validation", () => {
	const item = { product: TEA, quantity: 1 };
	it.each<[string, Record<string, unknown>, RegExp]>([
		["no items", { items: [] }, /at least one product/],
		["a quantity of 0", { items: [{ ...item, quantity: 0 }] }, /at least 1/],
		["half a unit", { items: [{ ...item, quantity: 1.5 }] }, /whole number/],
		["a huge quantity", { items: [{ ...item, quantity: 10_001 }] }, /10000 or fewer/],
		["the same product twice", { items: [item, item] }, /add the quantities together/],
		["a price", { items: [{ ...item, unitPrice: 1 }] }, /unitPrice/],
		["a company", { items: [item], org_id: "org_demo" }, /org_id/],
		["something that isn't an email", { customerEmail: "Mehran", items: [item] }, /email address/],
		["a date that doesn't exist", { items: [item], orderDate: "2026-02-30" }, /real date/],
		["a date in the future", { items: [item], orderDate: "2999-01-01" }, /in the future/],
	])("refuses %s, and says why", async (_what, args, reason) => {
		expect(await refused(alice, { customerEmail: mehran, ...args })).toMatch(reason);
	});

	it("names everything it couldn't find, with similar names, in one answer", async () => {
		const message = await refused(alice, {
			customerEmail: "mehran@wrong.example",
			items: [item, { product: "Black Tea", quantity: 1 }, { product: "Zzz", quantity: 1 }],
		});
		expect(message).toContain("No customer has the email mehran@wrong.example");
		expect(message).toContain(`Mehran Traders <${mehran}>`);
		expect(message).toMatch(/No product is called "Black Tea"\. Similar: Black Tea 1kg/);
		expect(message).toContain('No product is called "Zzz". To see the catalog');
	});

	it("treats SQL in a name as a name", async () => {
		const name = "x'); DROP TABLE orders;--";
		const message = await refused(alice, {
			customerEmail: mehran,
			items: [{ product: name, quantity: 1 }],
		});
		expect(message).toContain(name);
	});
});

describe("one transaction", () => {
	const write = <T>(work: (tx: Database) => Promise<T>) =>
		createForTenant(env.HYPERDRIVE.connectionString)(contextFor(alice.orgId), work, "read write");

	it("saves no order when a line fails", async () => {
		const before = await orderCount();
		// The tool refuses a quantity of 0, so go around it, to the CHECK on order_items.
		await expect(
			write((tx) =>
				createOrder(tx, alice.orgId, {
					customerEmail: mehran,
					orderDate: "2026-12-01",
					items: [
						{ product: TEA, quantity: 1 },
						{ product: PAPER, quantity: 0 },
					],
				}),
			),
		).rejects.toMatchObject({ code: "23514" }); // check_violation
		expect(await orderCount()).toBe(before);
	});

	it("reports a rollback that Postgres doesn't call an error", async () => {
		await expect(
			write(async (tx) => {
				await tx.query("SELECT nope").catch(() => {});
			}),
		).rejects.toThrow("rolled back");
	});

	it("says the result is unknown when the connection drops at COMMIT", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		const work = write(async (tx) => {
			const { rows } = await tx.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
			const killer = new Client({ connectionString: env.HYPERDRIVE.connectionString });
			killer.on("error", () => {});
			await killer.connect();
			await killer.query("SELECT pg_terminate_backend($1)", [rows[0]?.pid]);
			await killer.end();
			await vi.waitFor(() => expect(log).toHaveBeenCalled(), { timeout: 5_000 });
		});
		const error = await work.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(CommitUnknownError);
		expect(createOrderError(error, mehran).content[0]).toMatchObject({
			text: expect.stringMatching(/may or may not exist.*list_orders/s),
		});
		expect(createOrderError(new Error("lost earlier"), mehran).content[0]).toMatchObject({
			text: expect.stringMatching(/^No order was saved/),
		});
		vi.restoreAllMocks();
	});
});

describe("tenant isolation", () => {
	it("can't use another company's customer or product, and doesn't say that they exist", async () => {
		const ask = (customerEmail: string, product: string) =>
			refused(bob, { customerEmail, items: [{ product, quantity: 1 }] });
		const others = await ask(mehran, TEA);
		const nobodys = await ask("nobody@nowhere.example", "Nothing At All");
		expect(others.replace(mehran, "?").replace(TEA, "?")).toBe(
			nobodys.replace("nobody@nowhere.example", "?").replace("Nothing At All", "?"),
		);
	});

	it("numbers each company's orders on its own and leaves the others alone", async () => {
		const before = await orderCount();
		const saved = await create(bob, {
			customerEmail: "only@bob.example",
			items: [{ product: "Bob Widget", quantity: 3 }],
		});
		expect(saved).toMatchObject({ orderNo: "SO-1001", total: 21.75 });
		expect(await orderCount()).toBe(before);
	});
});
