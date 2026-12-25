import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { CommitUnknownError, type ForTenant } from "../db/client.ts";
import { createOrder, type NotFound } from "../db/create-order.ts";
import { logDatabaseError, toolError } from "./errors.ts";

/** Today where the client's customers are, not in UTC, which is five hours behind. */
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format();

// strictObject refuses any field that isn't listed, such as a price or an org_id, instead of
// ignoring it. The model then learns that it can't set those.
const CreateOrderInput = z.strictObject({
	customerEmail: z
		.string()
		.trim()
		.toLowerCase()
		.max(254)
		.pipe(z.email({ error: "must be an email address, such as name@example.com" }))
		.describe("The email of an existing customer. list_orders shows it as customerEmail."),
	items: z
		.array(
			z.strictObject({
				product: z
					.string()
					.trim()
					.min(1, { error: "must name a product" })
					.max(200)
					.describe("The product's exact name in the catalog."),
				quantity: z
					.number()
					.int({ error: "must be a whole number" })
					.min(1, { error: "must be at least 1" })
					.max(10_000, { error: "must be 10000 or fewer" })
					.describe("How many units, from 1 to 10000."),
			}),
		)
		.min(1, { error: "must have at least one product" })
		.max(50, { error: "must have 50 products or fewer" })
		.refine((items) => new Set(items.map((i) => i.product)).size === items.length, {
			error: "must list each product once: add the quantities together",
		})
		.describe("What was ordered: each product once, with its quantity."),
	orderDate: z.iso
		.date({ error: "must be a real date written as YYYY-MM-DD" })
		.refine((date) => date <= today(), { error: "must not be in the future" })
		.optional()
		.describe("The day of the order, as YYYY-MM-DD. Leave it out for today (Pakistan time)."),
});

const CreateOrderOutput = z.object({
	orderNo: z.string(),
	orderDate: z.string(),
	customer: z.string(),
	currency: z.literal("PKR"),
	lines: z.array(
		z.object({
			product: z.string(),
			quantity: z.number().int(),
			unitPrice: z.number().describe("The catalog price when the order was saved."),
			lineTotal: z.number(),
		}),
	),
	total: z.number(),
});

/** Says everything that is wrong at once, so one more call is enough to put it right. */
function notFoundError(customerEmail: string, { customer, products }: NotFound) {
	const suggest = (similar: string[], otherwise: string) =>
		similar.length ? `Similar: ${similar.join("; ")}.` : otherwise;
	return toolError(
		[
			"No order was saved, because some names weren't found:",
			...(customer
				? [
						`- No customer has the email ${customerEmail}. ${suggest(customer.similar, "To look one up, call list_orders with part of the customer's name.")}`,
					]
				: []),
			...products.map(
				({ name, similar }) =>
					`- No product is called "${name}". ${suggest(similar, "To see the catalog, call answer_business_question with slow_products and limit 50.")}`,
			),
			"If one of these is clearly what the user meant, try again with it. Otherwise, ask the user.",
		].join("\n"),
	);
}

/** Records one new order for the caller's own company. */
export function registerCreateOrder(server: McpServer, forTenant: ForTenant): void {
	server.registerTool(
		"create_order",
		{
			title: "Create an order",
			description:
				"Record a new order for one of the signed-in user's own company's customers. Use it only when the user " +
				"asks to add or record an order, and only once you have the customer, the products and the quantities " +
				"from them: never guess one. The customer and products must already exist. The server sets the order " +
				"number, and uses today's catalog prices, so a price can't be given. Each call saves another order, so " +
				"never repeat a call that succeeded. Orders can't be changed or deleted here.",
			inputSchema: CreateOrderInput,
			outputSchema: CreateOrderOutput,
			annotations: {
				readOnlyHint: false,
				// It only adds an order, and never changes or removes anything.
				destructiveHint: false,
				// Calling it twice saves two orders.
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async ({ customerEmail, items, orderDate = today() }, ctx) => {
			try {
				const result = await forTenant(
					ctx,
					(db, orgId) => createOrder(db, orgId, { customerEmail, items, orderDate }),
					"read write",
				);
				if ("notFound" in result) return notFoundError(customerEmail, result.notFound);

				const { saved } = result;
				return {
					content: [
						{
							type: "text",
							text: [
								`Saved order ${saved.orderNo} for ${saved.customer}, dated ${saved.orderDate}. Amounts are in PKR.`,
								...saved.lines.map(
									(l) => `- ${l.quantity} x ${l.product} at ${l.unitPrice} = ${l.lineTotal}`,
								),
								`Total: ${saved.total}`,
							].join("\n"),
						},
					],
					structuredContent: { ...saved, currency: "PKR" as const },
				};
			} catch (error) {
				return createOrderError(error, customerEmail);
			}
		},
	);
}

/** Trying again is safe only when it is certain that nothing was saved. */
export function createOrderError(error: unknown, customerEmail: string) {
	logDatabaseError("create_order", error);
	return toolError(
		error instanceof CommitUnknownError
			? "The connection dropped while the order was being saved, so it may or may not exist. Don't repeat this call " +
					`yet. First call list_orders with customer ${customerEmail} and look for the order. Create it again only if it isn't there.`
			: "No order was saved, because the sales database couldn't finish. Wait a moment and try the same call again.",
	);
}
