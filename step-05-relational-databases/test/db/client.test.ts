import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { withReadOnlyDatabase } from "../../src/db/client.ts";

// These run inside the Workers runtime against the real Postgres that
// test/global-setup.ts starts, so they use pg exactly as the deployed Worker does.
afterEach(() => vi.restoreAllMocks());

describe("withReadOnlyDatabase", () => {
	it("connects from the Worker and passes values as parameters", async () => {
		const text = "Robert'); DROP TABLE orders;--";
		const rows = await withReadOnlyDatabase(env.DATABASE_URL, async (db) => {
			return (await db.query<{ value: string }>("SELECT $1::text AS value", [text])).rows;
		});
		expect(rows).toEqual([{ value: text }]);
	});

	it("logs nothing when it closes the connection normally", async () => {
		const log = vi.spyOn(console, "error");
		await withReadOnlyDatabase(env.DATABASE_URL, (db) => db.query("SELECT 1"));
		await new Promise((resolve) => setTimeout(resolve, 200)); // the socket closes a moment later
		expect(log).not.toHaveBeenCalled();
	});

	it("refuses to write, even when a query tries to", async () => {
		await expect(
			withReadOnlyDatabase(env.DATABASE_URL, (db) => db.query("CREATE TABLE oops (id integer)")),
		).rejects.toMatchObject({ code: "25006" }); // read_only_sql_transaction
	});

	it("sets a time limit on every statement", async () => {
		const rows = await withReadOnlyDatabase(env.DATABASE_URL, async (db) => {
			return (await db.query("SHOW statement_timeout")).rows;
		});
		expect(rows).toEqual([{ statement_timeout: "10s" }]);
	});

	it("reports a wrong SQL statement, which a mock would accept", async () => {
		await expect(
			withReadOnlyDatabase(env.DATABASE_URL, (db) => db.query("SELECT nope FROM missing_table")),
		).rejects.toMatchObject({ code: "42P01" }); // undefined_table
	});

	it("logs a dropped connection instead of crashing the request", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		const work = withReadOnlyDatabase(env.DATABASE_URL, async (db) => {
			const { rows } = await db.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
			// A second connection cuts the first one off while it is idle, as a restart would.
			const killer = new Client({ connectionString: env.DATABASE_URL });
			killer.on("error", () => {}); // every Client needs a listener, this one too
			await killer.connect();
			await killer.query("SELECT pg_terminate_backend($1)", [rows[0]?.pid]);
			await killer.end();
			await vi.waitFor(() => expect(log).toHaveBeenCalled(), { timeout: 5_000 });
			return db.query("SELECT 1");
		});
		await expect(work).rejects.toThrow();
		expect(log.mock.calls[0]?.[0]).toBe("Neon connection error");
	});

	it("fails with an error, not a hang, when the database can't be reached", async () => {
		const nowhere = new URL(env.DATABASE_URL);
		nowhere.port = "1";
		await expect(withReadOnlyDatabase(nowhere.href, (db) => db.query("SELECT 1"))).rejects.toThrow(
			/cannot connect/,
		);
	});
});
