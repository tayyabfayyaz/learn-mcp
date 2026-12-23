import { Client } from "pg";

/** The part of a pg client that queries need. Callers can't connect, close or change it. */
export type Database = Pick<Client, "query">;

/** How long to wait for a connection. A sleeping Neon database usually wakes well within this. */
const CONNECT_TIMEOUT_MS = 10_000;
/** Postgres itself stops any single statement that runs longer than this. */
const STATEMENT_TIMEOUT = "10s";

/**
 * Logs what went wrong without logging data. A Postgres error can carry row values
 * in `detail`, and a connection error could carry the address, so only these two
 * short fields are written.
 */
function logConnectionError(error: Error & { code?: string }): void {
	console.error("Neon connection error", { code: error.code ?? "none", message: error.message });
}

/**
 * Opens one connection, runs `work` in a read-only transaction, and closes it.
 *
 * - One client per call, never one in module scope: a Worker can't share a socket
 *   between requests. Step 06 puts Hyperdrive in front, so opening one gets cheap.
 * - READ ONLY means Postgres refuses any INSERT, UPDATE, DELETE or CREATE in here,
 *   even if a query has a mistake in it.
 */
export async function withReadOnlyDatabase<T>(
	connectionString: string,
	work: (db: Database) => Promise<T>,
): Promise<T> {
	const client = new Client({
		connectionString,
		connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
	});
	// If the connection drops while no query is waiting, pg emits an "error" event.
	// An "error" event with no listener is thrown as an unhandled error, which would
	// crash the request. Attach this before connect(), so there is never a gap.
	// Closing the connection ourselves also reports "socket closed", which isn't a problem.
	let closing = false;
	client.on("error", (error) => {
		if (!closing) logConnectionError(error);
	});

	try {
		await client.connect();
		await client.query("BEGIN READ ONLY");
		// LOCAL: the limit ends with this transaction, so it can't leak to another
		// request through Neon's connection pooler.
		await client.query(`SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT}'`);
		const result = await work(client);
		await client.query("COMMIT");
		return result;
	} finally {
		// Closing the connection also rolls back a transaction that didn't commit.
		// A failure to close must not hide the result or the real error.
		closing = true;
		await client.end().catch(logConnectionError);
	}
}
