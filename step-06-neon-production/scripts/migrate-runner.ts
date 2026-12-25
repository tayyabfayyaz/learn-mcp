import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Client } from "pg";
import { setCompany } from "../src/db/client.ts";
import { DEMO_ORG_ID } from "./seed-company.ts";

export interface Migration {
	version: number;
	name: string;
	sql: string;
	checksum: string;
}

export interface MigrationStatus {
	applied: string[];
	pending: Migration[];
}

/** 0001_flat_sales.sql: four digits, then lower-case words joined by underscores. */
const FILE_NAME = /^(\d{4})_[a-z0-9_]+\.sql$/;
/** Any fixed number works. Every run asks Postgres for the same lock, so only one gets it. */
const LOCK_ID = 5_050_505;

/** Reads the numbered SQL files, in order, and refuses names or numbers that aren't clear. */
export async function readMigrations(directory: string): Promise<Migration[]> {
	const names = (await readdir(directory)).filter((name) => name.endsWith(".sql")).sort();
	const migrations: Migration[] = [];
	for (const name of names) {
		const match = FILE_NAME.exec(name);
		if (!match) throw new Error(`${name}: name it like 0001_what_it_does.sql`);
		const version = Number(match[1]);
		if (migrations.at(-1)?.version === version) {
			throw new Error(`${name}: another file already uses the number ${match[1]}`);
		}
		// Git on Windows may change line endings, which must not look like an edit.
		const sql = (await readFile(join(directory, name), "utf8")).replaceAll("\r\n", "\n");
		if (/^\s*(begin|commit|rollback)\s*;/im.test(sql)) {
			throw new Error(`${name}: leave out BEGIN and COMMIT, the runner adds the transaction`);
		}
		migrations.push({
			version,
			name,
			sql,
			checksum: createHash("sha256").update(sql).digest("hex"),
		});
	}
	return migrations;
}

/**
 * Compares the files with the rows in schema_migrations. It throws if history was
 * changed: every database must have run exactly the same files in the same order.
 */
async function compare(client: Client, migrations: Migration[]): Promise<MigrationStatus> {
	const { rows } = await client.query<{ version: number; name: string; checksum: string }>(
		"SELECT version, name, checksum FROM public.schema_migrations ORDER BY version",
	);
	const byVersion = new Map(migrations.map((m) => [m.version, m]));
	for (const row of rows) {
		const file = byVersion.get(row.version);
		if (file?.name !== row.name) {
			throw new Error(`${row.name} ran on this database, but its file is missing or renamed`);
		}
		if (file.checksum !== row.checksum) {
			throw new Error(`${row.name} was edited after it ran. Undo that, and add a new migration.`);
		}
	}
	const latest = rows.at(-1)?.version ?? 0;
	const done = new Set(rows.map((row) => row.version));
	const pending = migrations.filter((m) => !done.has(m.version));
	const late = pending.find((m) => m.version < latest);
	if (late) throw new Error(`${late.name} comes before a migration that already ran. Renumber it.`);
	return { applied: rows.map((row) => row.name), pending };
}

/** Lists what has run and what hasn't, without changing the database. */
export async function migrationStatus(client: Client, directory: string): Promise<MigrationStatus> {
	const migrations = await readMigrations(directory);
	const { rows } = await client.query<{ found: boolean }>(
		"SELECT to_regclass('public.schema_migrations') IS NOT NULL AS found",
	);
	return rows[0]?.found ? compare(client, migrations) : { applied: [], pending: migrations };
}

/**
 * Applies every file that hasn't run yet, in order, and returns their names.
 *
 * Each file and its row in schema_migrations share one transaction, so either both
 * are saved or neither is. A failed file leaves nothing half done.
 */
export async function migrate(client: Client, directory: string): Promise<string[]> {
	const migrations = await readMigrations(directory);
	const lock = await client.query<{ locked: boolean }>(
		"SELECT pg_try_advisory_lock($1) AS locked",
		[LOCK_ID],
	);
	if (!lock.rows[0]?.locked)
		throw new Error("Another migration run is in progress. Try again soon.");
	try {
		await client.query(`
			CREATE TABLE IF NOT EXISTS public.schema_migrations (
				version    integer     PRIMARY KEY,
				name       text        NOT NULL UNIQUE,
				checksum   text        NOT NULL,
				applied_at timestamptz NOT NULL DEFAULT now()
			)`);
		const { pending } = await compare(client, migrations);
		for (const migration of pending) {
			await client.query("BEGIN");
			try {
				// Row-level security holds for the owner too. The sample rows belong to the demo
				// company, so a migration works as that company unless it sets another one.
				await setCompany(client, DEMO_ORG_ID);
				await client.query(migration.sql);
				await client.query(
					"INSERT INTO public.schema_migrations (version, name, checksum) VALUES ($1, $2, $3)",
					[migration.version, migration.name, migration.checksum],
				);
				await client.query("COMMIT");
			} catch (error) {
				await client.query("ROLLBACK");
				const reason = error instanceof Error ? error.message : String(error);
				throw new Error(`${migration.name} failed and was rolled back: ${reason}`, {
					cause: error,
				});
			}
		}
		return pending.map((m) => m.name);
	} finally {
		await client.query("SELECT pg_advisory_unlock($1)", [LOCK_ID]);
	}
}
