// Applies db/migrations/ to one Neon branch, in order, and records what ran.
//
//   npm run db:migrate            the dev branch      (.env.dev)
//   npm run db:migrate:step-06    the step-06 branch  (.env.step-06)
//   npm run db:status             lists what ran on the dev branch, and changes nothing
//
// Each file holds one line, MIGRATE_DATABASE_URL=..., with that branch's DIRECT
// connection string. Git ignores both files. This runs in Node, never in the Worker.
import { fileURLToPath } from "node:url";
import { run, withBranch } from "./connection.ts";
import { migrate, migrationStatus } from "./migrate-runner.ts";

const directory = fileURLToPath(new URL("../db/migrations", import.meta.url));

run(async () => {
	const [target = "", flag] = process.argv.slice(2);
	await withBranch(target, async (client) => {
		if (flag === "--status") {
			const { applied, pending } = await migrationStatus(client, directory);
			for (const name of applied) console.log(`  applied  ${name}`);
			for (const { name } of pending) console.log(`  pending  ${name}`);
			if (!applied.length && !pending.length) console.log("  no migrations yet");
			return;
		}
		const names = await migrate(client, directory);
		for (const name of names) console.log(`  applied  ${name}`);
		if (!names.length) console.log("  nothing to apply");
	});
});
