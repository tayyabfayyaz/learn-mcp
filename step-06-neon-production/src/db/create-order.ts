import type { Database } from "./client.ts";

export interface NewOrder {
	customerEmail: string;
	/** YYYY-MM-DD */
	orderDate: string;
	/** Each product once, by its exact name. */
	items: { product: string; quantity: number }[];
}

export interface SavedOrder {
	orderNo: string;
	orderDate: string;
	customer: string;
	lines: { product: string; quantity: number; unitPrice: number; lineTotal: number }[];
	total: number;
}

/** What the caller's company doesn't have, with names it does have that look similar. */
export interface NotFound {
	customer?: { similar: string[] };
	products: { name: string; similar: string[] }[];
}

const CUSTOMER_SQL = "SELECT customer_id, name FROM customers WHERE org_id = $1 AND email = $2";
const PRODUCTS_SQL = "SELECT product_id, name FROM products WHERE org_id = $1 AND name = ANY ($2)";

// Up to five of the company's own names that share a word with what was asked for, the ones
// that share most words first.
const SIMILAR_CUSTOMERS_SQL = `
	SELECT name || ' <' || email || '>' AS label FROM customers AS c
	CROSS JOIN LATERAL (
		SELECT count(*) AS hits FROM unnest($2::text[]) AS w (word)
		WHERE strpos(lower(c.name), word) > 0 OR strpos(split_part(c.email, '@', 1), word) > 0
	) AS m
	WHERE c.org_id = $1 AND hits > 0 ORDER BY hits DESC, label LIMIT 5`;
const SIMILAR_PRODUCTS_SQL = `
	SELECT name AS label FROM products AS p
	CROSS JOIN LATERAL (
		SELECT count(*) AS hits FROM unnest($2::text[]) AS w (word) WHERE strpos(lower(p.name), word) > 0
	) AS m
	WHERE p.org_id = $1 AND hits > 0 ORDER BY hits DESC, label LIMIT 5`;

const words = (text: string) => [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])];

// Two orders at the same moment must not get the same number. The second one waits here until
// the first one's transaction ends. Each company has its own lock, so it only waits for itself.
// This lock works through Hyperdrive because it ends with the transaction.
const LOCK_SQL = "SELECT pg_advisory_xact_lock(hashtextextended('order_no:' || $1, 0))";
const NEXT_NUMBER_SQL = `
	SELECT 'SO-' || coalesce(max(substring(order_no FROM '^SO-([0-9]{1,9})$')::bigint), 1000) + 1 AS "orderNo"
	FROM orders WHERE org_id = $1`;

const INSERT_ORDER_SQL = `
	INSERT INTO orders (org_id, order_no, customer_id, order_date) VALUES ($1, $2, $3, $4)
	RETURNING order_id`;

// The price is copied from products as the line is written, so it is today's price now and
// stays the price of this sale when products.price changes (see 0004).
const INSERT_ITEMS_SQL = `
	WITH saved AS (
		INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
		SELECT p.org_id, $2, item.line_no, p.product_id, item.quantity, p.price
		FROM unnest($3::bigint[], $4::integer[]) WITH ORDINALITY AS item (product_id, quantity, line_no)
		JOIN products AS p ON p.org_id = $1 AND p.product_id = item.product_id
		RETURNING org_id, product_id, line_no, quantity, unit_price
	)
	SELECT p.name AS product, saved.quantity, saved.unit_price::float8 AS "unitPrice",
		(saved.quantity * saved.unit_price)::float8 AS "lineTotal",
		(sum(saved.quantity * saved.unit_price) OVER ())::float8 AS total
	FROM saved JOIN products AS p USING (org_id, product_id)
	WHERE p.org_id = $1
	ORDER BY saved.line_no`;

/**
 * Saves an order and its lines for one company. Call it inside a "read write" forTenant, so that
 * a failure on any line also undoes the order. If the customer or a product doesn't exist, it
 * writes nothing and says what is missing.
 */
export async function createOrder(
	db: Database,
	orgId: string,
	{ customerEmail, orderDate, items }: NewOrder,
): Promise<{ saved: SavedOrder } | { notFound: NotFound }> {
	const customer = (
		await db.query<{ customer_id: string; name: string }>(CUSTOMER_SQL, [orgId, customerEmail])
	).rows[0];
	const products = (
		await db.query<{ product_id: string; name: string }>(PRODUCTS_SQL, [
			orgId,
			items.map((item) => item.product),
		])
	).rows;
	const idOf = new Map(products.map((p) => [p.name, p.product_id]));

	const similar = async (sql: string, text: string) =>
		(await db.query<{ label: string }>(sql, [orgId, words(text)])).rows.map((row) => row.label);
	const notFound: NotFound = { products: [] };
	if (!customer) {
		const mailbox = customerEmail.split("@")[0] ?? "";
		notFound.customer = { similar: await similar(SIMILAR_CUSTOMERS_SQL, mailbox) };
	}
	for (const { product } of items) {
		if (!idOf.has(product)) {
			notFound.products.push({
				name: product,
				similar: await similar(SIMILAR_PRODUCTS_SQL, product),
			});
		}
	}
	if (!customer || notFound.products.length) return { notFound };

	await db.query(LOCK_SQL, [orgId]);
	const orderNo = (await db.query<{ orderNo: string }>(NEXT_NUMBER_SQL, [orgId])).rows[0]?.orderNo;
	const orderId = (
		await db.query<{ order_id: string }>(INSERT_ORDER_SQL, [
			orgId,
			orderNo,
			customer.customer_id,
			orderDate,
		])
	).rows[0]?.order_id;
	const { rows } = await db.query<SavedOrder["lines"][number] & { total: number }>(
		INSERT_ITEMS_SQL,
		[orgId, orderId, items.map((i) => idOf.get(i.product)), items.map((i) => i.quantity)],
	);
	// A product deleted a moment ago would silently lose its line. Throwing undoes the order too.
	if (!orderNo || rows.length !== items.length) throw new Error("Not every line was saved");
	return {
		saved: {
			orderNo,
			orderDate,
			customer: customer.name,
			lines: rows.map(({ product, quantity, unitPrice, lineTotal }) => ({
				product,
				quantity,
				unitPrice,
				lineTotal,
			})),
			total: rows[0]?.total ?? 0,
		},
	};
}
