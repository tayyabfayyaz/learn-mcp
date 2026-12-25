import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// A function, so the local address can differ from the deployed one: `npm run dev`
// evaluates it in "development" mode, and building for `npm run deploy` in "production".
export default defineConfig(({ mode }) => ({
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live while they are graded.
		name: "learn-mcp-step-06",
		// Today's date in UTC (a local date ahead of UTC is rejected). No nodejs_compat flag:
		// Node.js compatibility is on by default for dates from 2026-08-04.
		compatibilityDate: "2026-12-25",
		entrypoint,
		env: {
			// Sign-in data only (Better Auth's users, sessions, companies and OAuth clients). Business data never goes here.
			// Step 06 has its own database (learn-mcp-step-06-auth), never another step's.
			AUTH_DB: bindings.d1({ id: "37c0663b-6ae3-4cce-80be-519c80e2d9b2" }),
			// The public address of this Worker. Better Auth uses it as the OAuth issuer, and
			// /mcp under it is the resource every token is bound to.
			BETTER_AUTH_URL: bindings.text(
				mode === "development"
					? "http://localhost:5173"
					: "https://learn-mcp-step-06.learn-mcp-step-1.workers.dev",
			),
			// Signs sessions and encrypts Better Auth's keys. Set it with `cf workers secrets update
			// BETTER_AUTH_SECRET` in your own terminal, and in .dev.vars locally. Never commit it.
			BETTER_AUTH_SECRET: bindings.secret(),
			// Business data in Neon, through Hyperdrive's connection pool. The config behind this ID
			// points at the step-06 branch, signs in as stockroom_connector and has query caching off.
			// Locally, `npm run dev` skips Hyperdrive and uses the dev branch: see .env.example.
			HYPERDRIVE: bindings.hyperdrive({ id: "6f536ca3da7f4ec79f8ad017cb02168b" }),
		},
	},
}));
