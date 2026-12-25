import type { Client } from "pg";
import { COMPARISON_NAMES } from "../../src/db/comparisons.ts";
import { QUESTION_NAMES } from "../../src/db/questions.ts";

/** Every business table, parents first. */
export const TABLES = [
	"customers",
	"categories",
	"products",
	"orders",
	"order_items",
	"staging.flat_sales",
	"staging.sales_1nf",
	"staging.orders_2nf",
	"staging.products_2nf",
	"staging.order_items_2nf",
];

/** A made-up company whose every name contains its mark, so a leaked row can't go unnoticed. */
export interface Company {
	orgId: string;
	mark: string;
	/** Two prices, two orders and two months, so that each of the ten questions has an answer. */
	prices: [number, number];
}

/** Adds one company's rows to every table. `db` must skip row-level security. */
export async function addCompany(db: Client, { orgId, mark, prices }: Company): Promise<void> {
	const add = (table: string, ...rows: unknown[][]) =>
		Promise.all(
			rows.map((row) =>
				db.query(
					`INSERT INTO ${table} VALUES (${["$1", ...row.map((_, i) => `$${i + 2}`)].join()})`,
					[orgId, ...row],
				),
			),
		);
	const [customer, email, city] = [
		`${mark} Shop`,
		`shop@${mark.toLowerCase()}.example`,
		`${mark} City`,
	];
	const [product, category] = [`${mark} Product`, `${mark} Category`];
	const id = async (sql: string) =>
		Object.values((await db.query<Record<string, string>>(sql, [orgId])).rows[0] ?? {})[0];

	await db.query("INSERT INTO customers (org_id, name, email, city) VALUES ($1, $2, $3, $4)", [
		orgId,
		customer,
		email,
		city,
	]);
	await db.query("INSERT INTO categories (org_id, name) VALUES ($1, $2)", [orgId, category]);
	await db.query(
		`INSERT INTO products (org_id, category_id, name, price)
		 SELECT org_id, category_id, $2, $3 FROM categories WHERE org_id = $1`,
		[orgId, product, prices[1]],
	);
	const customerId = await id("SELECT customer_id FROM customers WHERE org_id = $1");
	const productId = await id("SELECT product_id FROM products WHERE org_id = $1");
	await add("staging.products_2nf", [product, category, prices[1]]);
	for (const [i, price] of prices.entries()) {
		const [no, date] = [`${mark}-${i + 1}`, `2026-0${i + 4}-15`];
		const { rows } = await db.query<{ order_id: string }>(
			"INSERT INTO orders (org_id, order_no, customer_id, order_date) VALUES ($1, $2, $3, $4) RETURNING order_id",
			[orgId, no, customerId, date],
		);
		await add("order_items", [rows[0]?.order_id, 1, productId, 1, price]);
		const buyer = [customer, email, city];
		await add("staging.flat_sales", [no, 1, date, ...buyer, product, category, `${price}.00`, "1"]);
		await add("staging.sales_1nf", [no, product, 1, date, ...buyer, category, price, 1]);
		await add("staging.orders_2nf", [no, date, ...buyer]);
		await add("staging.order_items_2nf", [no, product, 1, price, 1]);
	}
}

export async function removeCompanies(db: Client, orgIds: string[]): Promise<void> {
	for (const table of [...TABLES].reverse()) {
		await db.query(`DELETE FROM ${table} WHERE org_id = ANY ($1)`, [orgIds]);
	}
}

type Call = [tool: string, args: Record<string, unknown>];

/** Every sales tool that reads, with every question and grouping it can be asked. */
export const READ_CALLS: Call[] = [
	["describe_schema", {}],
	["list_orders", {}],
	["list_orders", { from: "2026-01-01", to: "2026-12-31", limit: 1 }],
	...QUESTION_NAMES.map((question): Call => ["answer_business_question", { question, limit: 50 }]),
	...["month", "product", "customer"].map((groupBy): Call => ["get_sales_summary", { groupBy }]),
	...COMPARISON_NAMES.map((question): Call => ["compare_designs", { question }]),
];

/** Asks for things that belong to `other`, by their exact names. Nothing may be found. */
export const callsFor = (other: string): Call[] => [
	["list_orders", { customer: other }],
	["list_orders", { product: other }],
	[
		"create_order",
		{
			customerEmail: `shop@${other.toLowerCase()}.example`,
			items: [{ product: `${other} Product`, quantity: 1 }],
		},
	],
];
