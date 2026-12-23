import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, inject, it } from "vite-plus/test";
import { migrate, migrationStatus } from "../../scripts/migrate-runner.ts";

// The runner is a Node script, so these tests run in Node. Each one gets its own
// empty database on the test run's Postgres, and its own folder of SQL files.
let admin: Client;
let client: Client;
let folder: string;
let database: string;

const file = (name: string, sql: string) => writeFile(join(folder, name), sql);
const connectTo = async (name: string) => {
	const url = new URL(inject("adminDatabaseUrl"));
	url.pathname = `/${name}`;
	const connection = new Client({ connectionString: url.href });
	await connection.connect();
	return connection;
};
const tableExists = async (name: string) =>
	(await client.query("SELECT to_regclass($1) IS NOT NULL AS found", [name])).rows[0].found;

beforeEach(async () => {
	folder = await mkdtemp(join(tmpdir(), "learn-mcp-migrations-"));
	database = `runner_${randomBytes(6).toString("hex")}`;
	admin = await connectTo("postgres");
	await admin.query(`CREATE DATABASE ${database}`);
	client = await connectTo(database);
	await file("0001_companies.sql", "CREATE TABLE companies (id integer PRIMARY KEY);");
	await file(
		"0002_shops.sql",
		"CREATE TABLE shops (company_id integer REFERENCES companies (id));",
	);
});

afterEach(async () => {
	await client.end();
	await admin.query(`DROP DATABASE ${database} WITH (FORCE)`);
	await admin.end();
	await rm(folder, { recursive: true, force: true });
});

describe("migrate", () => {
	it("applies the files in order and records them, then has nothing left to do", async () => {
		expect(await migrate(client, folder)).toEqual(["0001_companies.sql", "0002_shops.sql"]);
		const { rows } = await client.query(
			"SELECT version, name FROM schema_migrations ORDER BY version",
		);
		expect(rows).toEqual([
			{ version: 1, name: "0001_companies.sql" },
			{ version: 2, name: "0002_shops.sql" },
		]);
		expect(await migrate(client, folder)).toEqual([]);
	});

	it("rolls a failed file back completely and doesn't record it", async () => {
		await file("0003_broken.sql", "CREATE TABLE half_done (id integer); SELECT * FROM missing;");
		await expect(migrate(client, folder)).rejects.toThrow(/0003_broken\.sql failed.*missing/);
		expect(await tableExists("half_done")).toBe(false);
		expect((await migrationStatus(client, folder)).applied).toHaveLength(2);
	});

	it("refuses to continue when a file that already ran was edited", async () => {
		await migrate(client, folder);
		await file("0001_companies.sql", "CREATE TABLE companies (id bigint PRIMARY KEY);");
		await expect(migrate(client, folder)).rejects.toThrow(/0001_companies\.sql was edited/);
	});

	it("doesn't mistake Windows line endings for an edit", async () => {
		await file("0003_lines.sql", "SELECT 1;\nSELECT 2;\n");
		await migrate(client, folder);
		await file("0003_lines.sql", "SELECT 1;\r\nSELECT 2;\r\n");
		expect(await migrate(client, folder)).toEqual([]);
	});

	it("refuses a new file numbered before one that already ran", async () => {
		await file("0005_later.sql", "SELECT 1;");
		await migrate(client, folder);
		await file("0004_too_late.sql", "SELECT 1;");
		await expect(migrate(client, folder)).rejects.toThrow(/0004_too_late\.sql comes before/);
	});

	it("refuses an unclear name, a repeated number and a file with its own COMMIT", async () => {
		await file("three.sql", "SELECT 1;");
		await expect(migrate(client, folder)).rejects.toThrow(/three\.sql: name it like/);
		await rm(join(folder, "three.sql"));
		await file("0002_again.sql", "SELECT 1;");
		await expect(migrate(client, folder)).rejects.toThrow(/already uses the number 0002/);
		await rm(join(folder, "0002_again.sql"));
		await file("0003_commit.sql", "SELECT 1;\nCOMMIT;");
		await expect(migrate(client, folder)).rejects.toThrow(/leave out BEGIN and COMMIT/);
	});

	it("lets only one run at a time change the database", async () => {
		await file("0003_slow.sql", "SELECT pg_sleep(1);");
		const other = await connectTo(database);
		try {
			const results = await Promise.allSettled([migrate(client, folder), migrate(other, folder)]);
			expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
		} finally {
			await other.end();
		}
	});
});

describe("migrationStatus", () => {
	it("lists pending files without changing the database", async () => {
		const { applied, pending } = await migrationStatus(client, folder);
		expect(applied).toEqual([]);
		expect(pending.map((m) => m.name)).toEqual(["0001_companies.sql", "0002_shops.sql"]);
		expect(await tableExists("public.schema_migrations")).toBe(false);
	});
});
