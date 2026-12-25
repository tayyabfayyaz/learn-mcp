import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createForTenant, type Database } from "../../src/db/client.ts";
import { databaseError } from "../../src/tools/errors.ts";
import { contextFor } from "../helpers/direct-call.ts";

// These run inside the Workers runtime against the real Postgres that
// test/global-setup.ts starts, so they use pg exactly as the deployed Worker does.
afterEach(() => vi.restoreAllMocks());

const read = <T>(work: (db: Database) => Promise<T>, url = env.HYPERDRIVE.connectionString) =>
	createForTenant(url)(contextFor("org_client_test"), work);

describe("forTenant", () => {
	it("sets the company from the token, for its own transaction", async () => {
		const forTenant = createForTenant(env.HYPERDRIVE.connectionString);
		const company = await forTenant(contextFor("org_from_token"), async (db, orgId) => {
			const { rows } = await db.query("SELECT current_setting('app.tenant_id') AS set");
			return [orgId, rows[0]];
		});
		expect(company).toEqual(["org_from_token", { set: "org_from_token" }]);
	});

	it("refuses to run without a verified identity", async () => {
		const work = vi.fn<(db: Database) => Promise<void>>();
		await expect(createForTenant(env.HYPERDRIVE.connectionString)({}, work)).rejects.toThrow(
			/No signed-in user/,
		);
		expect(work).not.toHaveBeenCalled();
	});

	it("connects from the Worker and passes values as parameters", async () => {
		const text = "Robert'); DROP TABLE orders;--";
		const rows = await read(async (db) => {
			return (await db.query<{ value: string }>("SELECT $1::text AS value", [text])).rows;
		});
		expect(rows).toEqual([{ value: text }]);
	});

	it("logs nothing when it closes the connection normally", async () => {
		const log = vi.spyOn(console, "error");
		await read((db) => db.query("SELECT 1"));
		await new Promise((resolve) => setTimeout(resolve, 200)); // the socket closes a moment later
		expect(log).not.toHaveBeenCalled();
	});

	it("refuses to write, even when a query tries to", async () => {
		await expect(read((db) => db.query("CREATE TABLE oops (id integer)"))).rejects.toMatchObject({
			code: "25006",
		}); // read_only_sql_transaction
	});

	it("sets a time limit on every statement", async () => {
		const rows = await read(async (db) => {
			return (await db.query("SHOW statement_timeout")).rows;
		});
		expect(rows).toEqual([{ statement_timeout: "10s" }]);
	});

	it("reports a wrong SQL statement, which a mock would accept", async () => {
		await expect(read((db) => db.query("SELECT nope FROM missing_table"))).rejects.toMatchObject({
			code: "42P01",
		}); // undefined_table
	});

	it("logs a dropped connection instead of crashing the request", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		const work = read(async (db) => {
			const { rows } = await db.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
			// A second connection cuts the first one off while it is idle, as a restart would.
			const killer = new Client({ connectionString: env.HYPERDRIVE.connectionString });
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
		const nowhere = new URL(env.HYPERDRIVE.connectionString);
		nowhere.port = "1";
		await expect(read((db) => db.query("SELECT 1"), nowhere.href)).rejects.toThrow(
			/cannot connect/,
		);
	});

	it("keeps rows out of logs and answers when a query fails", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		const secret = "Private Customer 0300-1234567";
		const failure = await read((db) => db.query("SELECT $1::text::integer", [secret])).catch(
			(error: unknown) => error,
		);
		expect(String(failure)).toContain(secret); // Postgres does repeat the value in its message
		const answer = databaseError("list_orders", failure);
		expect(JSON.stringify([answer, log.mock.calls])).not.toContain(secret);
		expect(log.mock.calls).toEqual([
			["sales database query failed", { tool: "list_orders", code: "22P02", name: "error" }],
		]);
	});
});
