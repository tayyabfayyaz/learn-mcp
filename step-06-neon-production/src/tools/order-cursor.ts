import { Buffer } from "node:buffer";
import { z } from "zod";

/** What the pages are filtered by. A cursor only fits the filters it was made for. */
export type Filters = [
	from: string | null,
	to: string | null,
	customer: string | null,
	product: string | null,
];

const Cursor = z.object({
	date: z.iso.date(),
	orderNo: z.string().min(1).max(100),
	filters: z.array(z.string().nullable()).length(4),
});

/**
 * Where the next page starts: the last order shown. It is encoded so that the model passes it
 * back as it is, not to keep a secret. Changing it can only move the start within the caller's
 * own orders, because the company always comes from the token and never from here.
 */
export function encodeCursor(date: string, orderNo: string, filters: Filters): string {
	return Buffer.from(JSON.stringify({ date, orderNo, filters })).toString("base64url");
}

/** The place a cursor points to, or null if it is damaged or was made for other filters. */
export function decodeCursor(
	cursor: string,
	filters: Filters,
): { date: string; orderNo: string } | null {
	try {
		const parsed = Cursor.parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
		return JSON.stringify(parsed.filters) === JSON.stringify(filters) ? parsed : null;
	} catch {
		return null;
	}
}
