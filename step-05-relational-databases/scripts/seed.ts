// Copies the sample sales into your own company, so your signed-in account sees them.
//
//   npm run db:seed -- <company id>            on the dev branch
//   npm run db:seed:step-05 -- <company id>    on the step-05 branch
//
// The company ID is the "id" of your row in the "organization" table of the sign-in
// database (D1). It exists once you have signed in to step 05 for the first time.
import { run, withBranch } from "./connection.ts";
import { seedCompany } from "./seed-company.ts";

run(async () => {
	const [target = "", orgId = ""] = process.argv.slice(2);
	await withBranch(target, async (client) => {
		const orders = await seedCompany(client, orgId);
		console.log(`  copied ${orders} orders into ${orgId}`);
	});
});
