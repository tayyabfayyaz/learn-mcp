import { z } from "zod";

// Inputs and outputs that several sales tools share, so they mean the same thing everywhere.

const day = (description: string) =>
	z.iso
		.date({ error: "must be a real date written as YYYY-MM-DD" })
		.optional()
		.describe(description);

/** The dates to cover. Spread it into a tool's input, and refine the whole with inOrder. */
export const period = {
	from: day(
		"First order date to include, as YYYY-MM-DD. Leave it out to start at the first order.",
	),
	to: day("Last order date to include, as YYYY-MM-DD. Leave it out to end at the latest order."),
};
export const inOrder = ({ from, to }: { from?: string; to?: string }) => !from || !to || from <= to;
export const inOrderError = { error: "from must be on or before to", path: ["from"] };

/** At most 50 rows, whatever the tool, so one answer can't fill the model's context. */
export const MAX_ROWS = 50;
export const limit = (defaultRows: number) =>
	z
		.number()
		.int()
		.min(1, { error: "must be at least 1" })
		.max(MAX_ROWS, { error: `must be ${MAX_ROWS} or fewer` })
		.default(defaultRows)
		.describe(`How many rows to return, from 1 to ${MAX_ROWS}. Defaults to ${defaultRows}.`);

export const PeriodOutput = z.object({
	from: z.string().nullable().describe("The first day asked for. null means no limit."),
	to: z.string().nullable().describe("The last day asked for. null means no limit."),
});

/** One row of a report: a column name and its value. */
export const ReportRow = z.record(z.string(), z.union([z.string(), z.number(), z.null()]));
export type ReportRow = z.infer<typeof ReportRow>;

/** Report rows as short lines of text. */
export const reportLines = (rows: ReportRow[]) =>
	rows
		.map(
			(row) =>
				`- ${Object.entries(row)
					.map(([key, value]) => `${key}: ${value ?? "none"}`)
					.join(", ")}`,
		)
		.join("\n");
