import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ForTenant } from "../db/client.ts";
import { type QuestionName, QUESTIONS, SALES_TOTAL_SQL } from "../db/questions.ts";
import { databaseError } from "./errors.ts";
import {
	inOrder,
	inOrderError,
	limit,
	period,
	PeriodOutput,
	ReportRow,
	reportLines,
} from "./inputs.ts";

const GROUPS = ["month", "product", "customer"] as const;

/** Each grouping is a question that answer_business_question already answers, with the same SQL. */
const QUESTION_FOR: Record<(typeof GROUPS)[number], QuestionName> = {
	month: "monthly_revenue",
	product: "top_products",
	customer: "best_customers",
};

const SummaryInput = z
	.object({
		groupBy: z
			.enum(GROUPS)
			.describe(
				"month: one row per month, newest first. product: best sellers by revenue first. customer: biggest spenders first.",
			),
		...period,
		limit: limit(12),
	})
	.refine(inOrder, inOrderError);

const Total = z.object({
	orders: z.number().int(),
	units: z.number().int(),
	revenue: z.number(),
});
const SummaryOutput = z.object({
	groupBy: z.enum(GROUPS),
	currency: z.literal("PKR"),
	period: PeriodOutput,
	total: Total.describe("Everything in the period, including rows that the limit left out."),
	rows: z.array(ReportRow),
	moreRows: z.boolean().describe("true when the limit left some rows out."),
});

/** Totals of the caller's own company's sales, by month, product or customer. */
export function registerGetSalesSummary(server: McpServer, forTenant: ForTenant): void {
	server.registerTool(
		"get_sales_summary",
		{
			title: "Summarize sales",
			description:
				"Total the signed-in user's own company's sales by month, product or customer, with the overall orders, " +
				"units and revenue for the period. Use it whenever the user wants totals, a trend over months, best " +
				"sellers or top customers. For a period such as last quarter, work out the dates and pass from and to. " +
				"Take the overall figure from total, not from adding up rows, because limit may leave rows out. For " +
				"individual orders use list_orders, and for cities, categories, slow products or lapsed customers use " +
				"answer_business_question.",
			inputSchema: SummaryInput,
			outputSchema: SummaryOutput,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ groupBy, from, to, limit }, ctx) => {
			const { answers, sql } = QUESTIONS[QUESTION_FOR[groupBy]];
			const dates = [from ?? null, to ?? null] as const;
			try {
				const { rows, total } = await forTenant(ctx, async (db, orgId) => ({
					// One extra row tells us whether the limit left anything out.
					rows: (await db.query<ReportRow>(sql, [orgId, ...dates, limit + 1])).rows,
					total: (await db.query<z.infer<typeof Total>>(SALES_TOTAL_SQL, [orgId, ...dates]))
						.rows[0] ?? { orders: 0, units: 0, revenue: 0 },
				}));
				const shown = rows.slice(0, limit);
				const moreRows = rows.length > limit;

				const text = shown.length
					? [
							`In all: ${total.orders} orders, ${total.units} units, revenue ${total.revenue}. Amounts are in PKR.`,
							`${answers}:`,
							reportLines(shown),
							...(moreRows ? ["More rows exist: raise limit (up to 50) to see them."] : []),
						].join("\n")
					: "There are no sales in that period.";
				return {
					content: [{ type: "text", text }],
					structuredContent: {
						groupBy,
						currency: "PKR" as const,
						period: { from: dates[0], to: dates[1] },
						total,
						rows: shown,
						moreRows,
					},
				};
			} catch (error) {
				return databaseError("get_sales_summary", error);
			}
		},
	);
}
