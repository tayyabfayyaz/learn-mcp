// Checks the connector role's rights and row-level security on one Neon branch. It only reads.
//
//   npm run db:check            the dev branch      (.env.dev)
//   npm run db:check:step-06    the step-06 branch  (.env.step-06)
import { policyProblems } from "./check-policies.ts";
import { connectorProblems } from "./check-roles.ts";
import { run, withBranch } from "./connection.ts";

run(async () => {
	await withBranch(process.argv[2] ?? "", async (client) => {
		const problems = [...(await connectorProblems(client)), ...(await policyProblems(client))];
		if (problems.length) throw new Error(problems.join("\n"));
		console.log("  the connector role has only the rights it needs, and no BYPASSRLS");
		console.log("  every table with an org_id forces row-level security, with no way around it");
	});
});
