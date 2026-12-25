import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ForTenant } from "../db/client.ts";
import { COUNT_ORDERS_SQL, LIST_ORDERS_SQL } from "../db/orders.ts";
import { databaseError, toolError } from "./errors.ts";
import { inOrder, inOrderError, limit, period } from "./inputs.ts";
import { decodeCursor, encodeCursor, type Filters } from "./order-cursor.ts";

const namePart = (description: string) =>
	z.string().trim().min(1).max(100).optional().describe(description);

const ListOrdersInput = z
	.object({
		...period,
		customer: namePart("Only orders from customers whose name or email contains this text."),
		product: namePart("Only orders that include a product whose name contains this text."),
		limit: limit(20),
		cursor: z
			.string()
			.max(2000)
			.optional()
			.describe(
				"To get the next page, pass nextCursor from the page before, with the same filters. Leave it out for the first page.",
			),
	})
	.refine(inOrder, inOrderError);

const Order = z.object({
	orderNo: z.string(),
	orderDate: z.string(),
	customer: z.string(),
	customerEmail: z.string(),
	city: z.string(),
	lines: z.number().int().describe("How many different products are on the order."),
	units: z.number().int(),
	total: z.number().describe("The whole order's value, at the prices when it was sold."),
});
const ListOrdersOutput = z.object({
	currency: z.literal("PKR"),
	matchingOrders: z.number().int().describe("How many orders match the filters, on all pages."),
	orders: z.array(Order),
	nextCursor: z
		.string()
		.nullable()
		.describe("Pass this as cursor for more. null on the last page."),
});
type Order = z.infer<typeof Order>;

/** Lists the caller's own company's orders, one page at a time. */
export function registerListOrders(server: McpServer, forTenant: ForTenant): void {
	server.registerTool(
		"list_orders",
		{
			title: "List orders",
			description:
				"List the signed-in user's own company's orders one by one, newest first, with date, customer and total. " +
				"Filter by dates, customer or product. Use it to find or browse particular orders, such as what one " +
				"customer ordered last month. It returns one page and says how many orders match in all. Fetch the next " +
				"page only if the user needs it, and narrow the filters instead of reading many pages. Don't add up pages " +
				"for a total: get_sales_summary does that exactly.",
			inputSchema: ListOrdersInput,
			outputSchema: ListOrdersOutput,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ from, to, customer, product, limit, cursor }, ctx) => {
			const filters: Filters = [from ?? null, to ?? null, customer ?? null, product ?? null];
			const start = cursor === undefined ? undefined : decodeCursor(cursor, filters);
			if (start === null) {
				return toolError(
					"That cursor doesn't fit these filters. Pass nextCursor exactly as it was returned, with the same " +
						"from, to, customer and product, or leave cursor out to start at the first page.",
				);
			}
			try {
				const { matching, rows } = await forTenant(ctx, async (db, orgId) => ({
					matching:
						(await db.query<{ matching: number }>(COUNT_ORDERS_SQL, [orgId, ...filters])).rows[0]
							?.matching ?? 0,
					// One extra row tells us whether there is another page.
					rows: (
						await db.query<Order>(LIST_ORDERS_SQL, [
							orgId,
							...filters,
							start?.date ?? null,
							start?.orderNo ?? null,
							limit + 1,
						])
					).rows,
				}));

				const orders = rows.slice(0, limit);
				const last = orders.at(-1);
				const nextCursor =
					rows.length > limit && last ? encodeCursor(last.orderDate, last.orderNo, filters) : null;

				const text = orders.length
					? [
							`${matching} orders match. This page has ${orders.length}, newest first. Totals are in PKR.`,
							...orders.map(
								(o) =>
									`- ${o.orderNo}, ${o.orderDate}, ${o.customer} (${o.city}): ${o.lines} products, ${o.units} units, total ${o.total}`,
							),
							nextCursor
								? `More orders follow. For the next page, use the same filters with cursor ${nextCursor}`
								: "This is the last page.",
						].join("\n")
					: matching
						? "There are no more orders after this page."
						: "No orders match. Try wider dates, or a shorter part of the customer's or product's name.";
				return {
					content: [{ type: "text", text }],
					structuredContent: {
						currency: "PKR" as const,
						matchingOrders: matching,
						orders,
						nextCursor,
					},
				};
			} catch (error) {
				return databaseError("list_orders", error);
			}
		},
	);
}
