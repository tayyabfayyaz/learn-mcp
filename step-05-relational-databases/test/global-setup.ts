import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import EmbeddedPostgres from "embedded-postgres";
import { Client } from "pg";
import type { TestProject } from "vite-plus/test/node";
import { migrate } from "../scripts/migrate-runner.ts";

declare module "vitest" {
	export interface ProvidedContext {
		/** A database with the real migrations applied, for tests inside the Worker. */
		databaseUrl: string;
		/** The same server's admin database, for tests that create their own database. */
		adminDatabaseUrl: string;
	}
}

function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			const port = typeof address === "object" && address ? address.port : 0;
			server.close(() => resolve(port));
		});
	});
}

/**
 * Starts a real Postgres that belongs to this test run, on this computer only, and
 * deletes it afterwards. It never reads .dev.vars or .env files, so the tests can't
 * reach a Neon branch. A mock would accept a wrong SQL statement; Postgres won't.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
	const folder = await mkdtemp(join(tmpdir(), "learn-mcp-step-05-"));
	const port = await freePort();
	const password = randomBytes(16).toString("hex");
	const postgres = new EmbeddedPostgres({
		databaseDir: join(folder, "data"),
		port,
		user: "postgres",
		password,
		persistent: false,
		// UTF-8 whatever the computer's language is, as on Neon.
		initdbFlags: [
			"--encoding=UTF8",
			"--locale-provider=builtin",
			"--builtin-locale=C.UTF-8",
			"--locale=C",
		],
		// io_method=sync: no helper processes for reading files, because on Windows they can
		// outlive a stopped Postgres and keep its folder locked.
		postgresFlags: ["-c", "listen_addresses=127.0.0.1", "-c", "io_method=sync"],
		onLog: () => {},
	});
	const url = (database: string) =>
		`postgresql://postgres:${password}@127.0.0.1:${port}/${database}`;
	const teardown = async () => {
		await postgres.stop();
		await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
	};

	try {
		await postgres.initialise();
		await postgres.start();
		await postgres.createDatabase("stockroom_test");
		const client = new Client({ connectionString: url("stockroom_test") });
		await client.connect();
		try {
			await migrate(client, fileURLToPath(new URL("../db/migrations", import.meta.url)));
		} finally {
			await client.end();
		}
	} catch (error) {
		await teardown().catch(() => {});
		throw error;
	}

	project.provide("databaseUrl", url("stockroom_test"));
	project.provide("adminDatabaseUrl", url("postgres"));
	return teardown;
}
