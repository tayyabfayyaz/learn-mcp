// Gives the connector role a new random password on one Neon branch, and saves it where it
// is needed. Run it yourself, in your own terminal. It never prints the password.
//
//   npm run db:password            the dev branch, saved in .env (for `npm run dev`)
//   npm run db:password:step-06    the step-06 branch, saved in hyperdrive.json
//
// Git ignores both files. Running it again replaces the password, so the old one stops working.
import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { Client } from "pg";
import { CONNECTOR_ROLE } from "./check-roles.ts";
import { connectionString, run, withBranch } from "./connection.ts";

run(async () => {
	const target = process.argv[2] ?? "";
	const password = randomBytes(24).toString("base64url");
	const url = await withBranch(target, async (owner) => {
		// ALTER ROLE can't take parameters. escapeLiteral quotes the value safely.
		await owner.query(`ALTER ROLE ${CONNECTOR_ROLE} PASSWORD ${owner.escapeLiteral(password)}`);
		const connector = new URL(await connectionString(target));
		connector.username = CONNECTOR_ROLE;
		connector.password = password;
		return connector;
	});

	// Prove it works before saving it.
	const client = new Client({ connectionString: url.href, connectionTimeoutMillis: 15_000 });
	client.on("error", () => {});
	try {
		await client.connect();
	} finally {
		await client.end().catch(() => {});
	}

	const file = target === "dev" ? ".env" : "hyperdrive.json";
	const content =
		target === "dev"
			? `# The dev branch as ${CONNECTOR_ROLE}, written by npm run db:password.\nCLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE=${url.href}\n`
			: `${JSON.stringify(
					{
						name: `learn-mcp-${target}`,
						origin: {
							scheme: "postgres",
							host: url.hostname,
							port: Number(url.port || 5432),
							database: url.pathname.slice(1),
							user: CONNECTOR_ROLE,
							password,
						},
						// The cache can't see which company is set, so it could mix two companies' rows.
						caching: { disabled: true },
					},
					null,
					2,
				)}\n`;
	await writeFile(new URL(`../${file}`, import.meta.url), content);
	console.log(`  ${CONNECTOR_ROLE} signs in with its new password, saved in ${file}`);
});
