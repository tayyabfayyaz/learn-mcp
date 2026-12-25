import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import { Client } from "pg";

const TARGETS = ["dev", "step-06"];

/** Reads a branch's direct connection string from .env.<target>, which Git ignores. */
export async function connectionString(target: string): Promise<string> {
	const file = `.env.${target}`;
	const text = await readFile(new URL(`../${file}`, import.meta.url), "utf8").catch(() => "");
	const value = parseEnv(text).MIGRATE_DATABASE_URL;
	if (!value) throw new Error(`Put MIGRATE_DATABASE_URL=<direct connection string> in ${file}`);
	let host: string;
	try {
		host = new URL(value).hostname;
	} catch {
		// Never print the value: it holds the password.
		throw new Error(`MIGRATE_DATABASE_URL in ${file} isn't a valid connection string`);
	}
	if (host.includes("-pooler")) {
		throw new Error(
			`${file} has the pooled address. Turn "Connection pooling" off in Neon and copy it again.`,
		);
	}
	return value;
}

/** Connects to one Neon branch, says which, runs `work` and always closes the connection. */
export async function withBranch<T>(
	target: string,
	work: (client: Client) => Promise<T>,
): Promise<T> {
	if (!TARGETS.includes(target)) throw new Error(`Choose a branch: ${TARGETS.join(" or ")}`);
	const client = new Client({
		connectionString: await connectionString(target),
		connectionTimeoutMillis: 15_000,
	});
	// Without a listener, a dropped connection would crash the script with no explanation.
	client.on("error", (error) => console.error(`Connection error: ${error.message}`));
	try {
		await client.connect();
		const server = await client.query<{ server_version: string }>("SHOW server_version");
		console.log(`Branch: ${target} (Postgres ${server.rows[0]?.server_version})`);
		return await work(client);
	} finally {
		await client.end().catch(() => {});
	}
}

/** Runs a script's main function, printing a short message instead of a stack trace. */
export function run(main: () => Promise<void>): void {
	main().catch((error: unknown) => {
		console.error(error instanceof Error ? error.message : error);
		process.exitCode = 1;
	});
}
