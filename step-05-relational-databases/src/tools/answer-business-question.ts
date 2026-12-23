import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { requireIdentity } from "../auth/identity.ts";
import { withReadOnlyDatabase } from "../db/client.ts";
import { QUESTION_NAMES, QUESTIONS } from "../db/questions.ts";
import { databaseError } from "./errors.ts";

const day = (description: string) =>
	z.iso
		.date({ error: "must be a real date written as YYYY-MM-DD" })
		.optional()
		.describe(description);

const AnswerInput = z
	.object({
		question: z
			.enum(QUESTION_NAMES)
			.describe(QUESTION_NAMES.map((name) => `${name}: ${QUESTIONS[name].answers}.`).join(" ")),
		from: day(
			"First order date to include, as YYYY-MM-DD. Leave it out to start at the first order.",
		),
		to: day("Last order date to include, as YYYY-MM-DD. Leave it out to end at the latest order."),
		limit: z
			.number()
			.int()
			.min(1, { error: "must be at least 1" })
			.max(50, { error: "must be 50 or fewer" })
			.default(12)
			.describe("How many rows to return, from 1 to 50. Defaults to 12."),
	})
	.refine(({ from, to }) => !from || !to || from <= to, {
		error: "from must be on or before to",
		path: ["from"],
	});

const AnswerOutput = z.object({
	question: z.enum(QUESTION_NAMES),
	answers: z.string().describe("What the rows show, and how they are sorted."),
	currency: z.literal("PKR").describe("The currency of every amount: Pakistani rupees."),
	period: z.object({
		from: z.string().nullable().describe("The first day asked for. null means no limit."),
		to: z.string().nullable().describe("The last day asked for. null means no limit."),
	}),
	dataCovers: z
		.object({ from: z.string(), to: z.string() })
		.nullable()
		.describe("The company's first and latest order dates. null when it has no orders."),
	rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))),
	moreRows: z.boolean().describe("true when the limit left some rows out."),
});
type Row = z.infer<typeof AnswerOutput>["rows"][number];

/** Answers one of ten named questions about the caller's own company, with fixed SQL. */
export function registerAnswerBusinessQuestion(server: McpServer, databaseUrl: string): void {
	server.registerTool(
		"answer_business_question",
		{
			title: "Answer a business question",
			description:
				"Answer a question about the signed-in user's own company's sales with exact figures from its database: " +
				"revenue, products, customers, cities, orders or prices. Use it whenever the user asks how sales are going, " +
				"what sells, or who buys. Pick the closest named question. For a period such as last month, work out the " +
				"dates and pass from and to. If nothing fits, tell the user which questions are available instead of guessing. " +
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
			const { orgId } = requireIdentity(ctx);
			const { answers, sql } = QUESTIONS[question];
			try {
				const { rows, covers } = await withReadOnlyDatabase(databaseUrl, async (db) => {
					// One extra row tells us whether the limit left anything out.
					const answer = await db.query<Row>(sql, [orgId, from ?? null, to ?? null, limit + 1]);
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
						shown
							.map(
								(row) =>
									`- ${Object.entries(row)
										.map(([key, value]) => `${key}: ${value ?? "none"}`)
										.join(", ")}`,
							)
							.join("\n");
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
