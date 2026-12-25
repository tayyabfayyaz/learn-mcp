import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ForTenant } from "../db/client.ts";
import { QUESTION_NAMES, QUESTIONS } from "../db/questions.ts";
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

const AnswerInput = z
	.object({
		question: z
			.enum(QUESTION_NAMES)
			.describe(QUESTION_NAMES.map((name) => `${name}: ${QUESTIONS[name].answers}.`).join(" ")),
		...period,
		limit: limit(12),
	})
	.refine(inOrder, inOrderError);

const AnswerOutput = z.object({
	question: z.enum(QUESTION_NAMES),
	answers: z.string().describe("What the rows show, and how they are sorted."),
	currency: z.literal("PKR").describe("The currency of every amount: Pakistani rupees."),
	period: PeriodOutput,
	dataCovers: z
		.object({ from: z.string(), to: z.string() })
		.nullable()
		.describe("The company's first and latest order dates. null when it has no orders."),
	rows: z.array(ReportRow),
	moreRows: z.boolean().describe("true when the limit left some rows out."),
});

/** Answers one of ten named questions about the caller's own company, with fixed SQL. */
export function registerAnswerBusinessQuestion(server: McpServer, forTenant: ForTenant): void {
	server.registerTool(
		"answer_business_question",
		{
			title: "Answer a business question",
			description:
				"Answer a question about the signed-in user's own company's sales with exact figures from its database: " +
				"revenue, products, customers, cities, orders or prices. Use it whenever the user asks how sales are going, " +
				"what sells, or who buys. Pick the closest named question. For a period such as last month, work out the " +
				"dates and pass from and to. If nothing fits, tell the user which questions are available instead of guessing. " +
				"For totals by month, product or customer use get_sales_summary, and for single orders use list_orders. " +
				"It can't run SQL or see other companies. To explain how the data is organised, use describe_schema.",
			inputSchema: AnswerInput,
			outputSchema: AnswerOutput,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ question, from, to, limit }, ctx) => {
			const { answers, sql } = QUESTIONS[question];
			try {
				const { rows, covers } = await forTenant(ctx, async (db, orgId) => {
					// One extra row tells us whether the limit left anything out.
					const answer = await db.query<ReportRow>(sql, [
						orgId,
						from ?? null,
						to ?? null,
						limit + 1,
					]);
					const dates = await db.query<{ from: string | null; to: string | null }>(
						`SELECT min(order_date)::text AS "from", max(order_date)::text AS "to"
						 FROM orders WHERE org_id = $1`,
						[orgId],
					);
					return { rows: answer.rows, covers: dates.rows[0] };
				});

				const dataCovers = covers?.from && covers.to ? { from: covers.from, to: covers.to } : null;
				const moreRows = rows.length > limit;
				const shown = rows.slice(0, limit);

				let text: string;
				if (!dataCovers) {
					text = "This company has no sales data yet, so there is nothing to answer from.";
				} else if (!shown.length) {
					text = `No matching sales in that period. The company's orders run from ${dataCovers.from} to ${dataCovers.to}.`;
				} else {
					text =
						`${answers}. Amounts are in PKR. Orders run from ${dataCovers.from} to ${dataCovers.to}.\n` +
						reportLines(shown);
					if (moreRows) text += `\nMore rows exist: raise limit (up to 50) to see them.`;
				}
				return {
					content: [{ type: "text", text }],
					structuredContent: {
						question,
						answers,
						currency: "PKR" as const,
						period: { from: from ?? null, to: to ?? null },
						dataCovers,
						rows: shown,
						moreRows,
					},
				};
			} catch (error) {
				return databaseError("answer_business_question", error);
			}
		},
	);
}
