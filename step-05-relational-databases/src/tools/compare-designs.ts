import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { requireIdentity } from "../auth/identity.ts";
import { withReadOnlyDatabase } from "../db/client.ts";
import {
	COMPARISON_NAMES,
	COMPARISONS,
	CONFLICTING_CITIES_SQL,
	LIST_CELLS_SQL,
	ONE_ORDER_FACTS_SQL,
	REPETITION_SQL,
} from "../db/comparisons.ts";
import { databaseError } from "./errors.ts";

/** Enough to explain a problem without filling the model's context. */
const MAX_EXAMPLES = 10;

const Difference = z.object({
	label: z.string().describe("The month, product, category, city or customer."),
	flat: z
		.number()
		.nullable()
		.describe("Revenue from the spreadsheet. null when it has no such row."),
	normalized: z
		.number()
		.nullable()
		.describe("Revenue from the normalized tables. null when they have no such row."),
});
const ListCell = z.object({
	orderNo: z.string(),
	products: z.string(),
	prices: z.string(),
	quantities: z.string(),
});
const ConflictingCity = z.object({
	customer: z.string(),
	cities: z.array(z.string()).describe("Every city the spreadsheet gives this customer."),
	normalizedCity: z.string().nullable().describe("The one city in the customers table."),
});
const OneOrderFact = z.object({
	kind: z.enum(["customer", "product"]),
	name: z.string(),
	orderNo: z.string().describe("Delete this order and the spreadsheet forgets the name."),
});
/** Up to ten examples, and how many there are in all. */
const examples = <T extends z.ZodType>(item: T) =>
	z.object({ total: z.number().int(), examples: z.array(item) });

const CompareDesignsOutput = z.object({
	question: z.enum(COMPARISON_NAMES),
	currency: z.literal("PKR"),
	totals: z.object({ flat: z.number(), normalized: z.number() }),
	matchingRows: z.number().int().describe("Answers that are the same in both designs."),
	differences: examples(Difference),
	anomalies: z.object({
		repetition: z
			.object({ rows: z.number().int(), customers: z.number().int() })
			.describe("The spreadsheet types customer details on every row, for this many customers."),
		listCells: examples(ListCell).describe("Rows with several products in one cell (breaks 1NF)."),
		update: examples(ConflictingCity).describe("Customers whose copied city disagrees."),
		insert: z.string().describe("What the spreadsheet can't store."),
		delete: examples(OneOrderFact).describe("Facts that vanish if one order is deleted."),
	}),
});

type Answer = { label: string; revenue: number };

function findDifferences(flat: Answer[], normalized: Answer[]) {
	const inFlat = new Map(flat.map((row) => [row.label, row.revenue]));
	const inNormalized = new Map(normalized.map((row) => [row.label, row.revenue]));
	const labels = [...new Set([...inFlat.keys(), ...inNormalized.keys()])].sort();
	return labels
		.map((label) => ({
			label,
			flat: inFlat.get(label) ?? null,
			normalized: inNormalized.get(label) ?? null,
		}))
		.filter((row) => row.flat !== row.normalized);
}

const total = (rows: Answer[]) =>
	Math.round(rows.reduce((sum, row) => sum + row.revenue, 0) * 100) / 100;
const firstFew = <T>(rows: T[]) => ({ total: rows.length, examples: rows.slice(0, MAX_EXAMPLES) });
const money = (value: number | null) => (value === null ? "no such row" : value.toFixed(2));

/** Asks both designs the same question about the caller's own company. */
export function registerCompareDesigns(server: McpServer, databaseUrl: string): void {
	server.registerTool(
		"compare_designs",
		{
			title: "Compare the old spreadsheet with the new tables",
			description:
				"Run one question against both the old flat sales spreadsheet and the normalized tables of the signed-in " +
				"user's own company, and report where the answers differ and which update, insert and delete anomalies the " +
				"spreadsheet has. Use it when the user asks why the spreadsheet was wrong, why a customer had two cities, " +
				"why two totals disagree, or why the data was normalized. The normalized figures are the correct ones, so " +
				"for an ordinary sales question use answer_business_question instead. It covers all dates and can't run SQL.",
			inputSchema: z.object({
				question: z
					.enum(COMPARISON_NAMES)
					.describe(
						"What to compare, always as revenue: monthly_revenue per month, top_products per product, " +
							"revenue_by_category per category, revenue_by_city per city, best_customers per customer and city. " +
							"revenue_by_city and best_customers show the effect of a customer with two cities.",
					),
			}),
			outputSchema: CompareDesignsOutput,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ question }, ctx) => {
			const { orgId } = requireIdentity(ctx);
			const queries = COMPARISONS[question];
			try {
				const found = await withReadOnlyDatabase(databaseUrl, async (db) => ({
					flat: (await db.query<Answer>(queries.flat, [orgId])).rows,
					normalized: (await db.query<Answer>(queries.normalized, [orgId])).rows,
					repetition: (await db.query<{ rows: number; customers: number }>(REPETITION_SQL, [orgId]))
						.rows[0] ?? { rows: 0, customers: 0 },
					lists: (await db.query<z.infer<typeof ListCell>>(LIST_CELLS_SQL, [orgId])).rows,
					cities: (await db.query<z.infer<typeof ConflictingCity>>(CONFLICTING_CITIES_SQL, [orgId]))
						.rows,
					lone: (await db.query<z.infer<typeof OneOrderFact>>(ONE_ORDER_FACTS_SQL, [orgId])).rows,
				}));

				const differences = findDifferences(found.flat, found.normalized);
				const labels = new Set([...found.flat, ...found.normalized].map((row) => row.label)).size;
				const result = {
					question,
					currency: "PKR" as const,
					totals: { flat: total(found.flat), normalized: total(found.normalized) },
					matchingRows: labels - differences.length,
					differences: firstFew(differences),
					anomalies: {
						repetition: found.repetition,
						listCells: firstFew(found.lists),
						update: firstFew(found.cities),
						insert:
							"Every spreadsheet row needs an order number, so a new product or customer can't be stored before its first order.",
						delete: firstFew(found.lone),
					},
				};
				if (!found.repetition.rows) {
					return {
						content: [
							{
								type: "text",
								text: "This company has no spreadsheet data, so there is nothing to compare.",
							},
						],
						structuredContent: result,
					};
				}

				const lines = [
					`${question}, in PKR. Spreadsheet total ${money(result.totals.flat)}, normalized total ${money(result.totals.normalized)} (correct).`,
					`${result.matchingRows} answers match and ${differences.length} differ:`,
					...result.differences.examples.map(
						(d) => `- ${d.label}: spreadsheet ${money(d.flat)}, normalized ${money(d.normalized)}`,
					),
					"Why:",
					`- ${found.lists.length} rows hold several products in one cell, so their prices aren't numbers and drop out of spreadsheet totals.`,
					...result.anomalies.update.examples.map(
						(c) =>
							`- Update anomaly: ${c.customer} is in ${c.cities.join(" and ")} in the spreadsheet, and in ${c.normalizedCity ?? "no city"} in customers.`,
					),
					`- Insert anomaly: ${result.anomalies.insert}`,
					...result.anomalies.delete.examples.map(
						(f) => `- Delete anomaly: deleting order ${f.orderNo} erases the ${f.kind} ${f.name}.`,
					),
				];
				return {
					content: [{ type: "text", text: lines.join("\n") }],
					structuredContent: result,
				};
			} catch (error) {
				return databaseError("compare_designs", error);
			}
		},
	);
}
