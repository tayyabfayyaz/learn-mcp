import type { ServerContext } from "@modelcontextprotocol/server";
import { Client } from "pg";
import { requireIdentity } from "../auth/identity.ts";

/** The part of a pg client that queries need. Callers can't connect, close or change it. */
export type Database = Pick<Client, "query">;

/** How long to wait for a connection. A sleeping Neon database usually wakes well within this. */
const CONNECT_TIMEOUT_MS = 10_000;
/** Postgres itself stops any single statement that runs longer than this. */
const STATEMENT_TIMEOUT = "10s";

/**
 * Logs what kind of failure it was, and nothing else. An error's message or detail could
 * hold a row or the database's address.
 */
function logConnectionError(error: Error & { code?: string }): void {
	console.error("Neon connection error", { code: error.code ?? "none", name: error.name });
}

/**
 * COMMIT was sent, but no answer came back, so the changes may or may not be saved. Every
 * other failure happens before COMMIT, and then Postgres has saved nothing.
 */
export class CommitUnknownError extends Error {
	override name = "CommitUnknownError";
}

/**
 * Sets the company whose rows this transaction may see and write (0007_row_level_security.sql).
 * `true` makes the setting end with the transaction. Without it, the setting would stay on a
 * pooled connection, and the next request to get that connection would start as this company.
 */
export async function setCompany(db: Database, orgId: string): Promise<void> {
	await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
}

/**
 * Runs `fn` in one transaction that can only see and write the caller's own company's rows,
 * then commits. The company comes from the verified token in `ctx`. `fn` also gets it, as
 * orgId, to name in every query: the filter is one lock and the policy is another.
 *
 * It is read-only unless `access` says otherwise: then Postgres refuses any INSERT, UPDATE,
 * DELETE or CREATE, even if a query has a mistake in it. If `fn` throws, nothing is saved.
 */
export type ForTenant = <T>(
	ctx: Pick<ServerContext, "http">,
	fn: (db: Database, orgId: string) => Promise<T>,
	access?: "read only" | "read write",
) => Promise<T>;

/**
 * Makes the forTenant that every tool uses. Tools get this function and never the connection
 * string, so they have no other way to reach the database.
 */
export function createForTenant(connectionString: string): ForTenant {
	return async (ctx, fn, access = "read only") => {
		const { orgId } = requireIdentity(ctx);
		// One client per call, never one in module scope: a Worker can't share a socket between
		// requests. Hyperdrive keeps the real connections open, so opening one is cheap.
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
			await client.query(access === "read write" ? "BEGIN" : "BEGIN READ ONLY");
			// LOCAL: like the company, the limit ends with this transaction.
			await client.query(`SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT}'`);
			await setCompany(client, orgId);
			const result = await fn(client, orgId);
			let ended: string;
			try {
				ended = (await client.query("COMMIT")).command;
			} catch (error) {
				throw new CommitUnknownError("No answer to COMMIT", { cause: error });
			}
			// Postgres answers ROLLBACK, without an error, if a statement had already failed.
			if (ended !== "COMMIT") throw new Error("The transaction was rolled back");
			return result;
		} finally {
			// Closing the connection also rolls back a transaction that didn't commit.
			// A failure to close must not hide the result or the real error.
			closing = true;
			await client.end().catch(logConnectionError);
		}
	};
}
