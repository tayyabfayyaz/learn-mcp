import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// A function, so the local address can differ from the deployed one: `npm run dev`
// evaluates it in "development" mode, and building for `npm run deploy` in "production".
export default defineConfig(({ mode }) => ({
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live while they are graded.
		name: "learn-mcp-step-04",
		// Today's date in UTC (a local date ahead of UTC is rejected). No nodejs_compat flag:
		// Node.js compatibility is on by default for dates from 2026-08-04.
		compatibilityDate: "2026-12-19",
		entrypoint,
		env: {
			// The notes live in Workers KV, which every copy of the Worker can read.
			// Step 04 has its own namespace (learn-mcp-step-04-notes), never step 03's or step 05's.
			// Paste the id that `cf kv namespaces create --title learn-mcp-step-04-notes` prints.
			// Local dev and tests use a local simulation of KV and don't need it.
			NOTES: bindings.kv({ id: "951929f22390427fad8d23f12a1fe709" }),
			// Sign-in data only (Better Auth's users, sessions, companies and OAuth clients). Business data never goes here.
			// Step 04 has its own database (learn-mcp-step-04-auth), never another step's.
			AUTH_DB: bindings.d1({ id: "f1687cdb-3e1d-4a2d-a6ad-1d716af8542d" }),
			// The public address of this Worker. Better Auth uses it as the OAuth issuer, and
			// /mcp under it is the resource every token is bound to.
			BETTER_AUTH_URL: bindings.text(
				mode === "development"
					? "http://localhost:5173"
					: "https://learn-mcp-step-04.learn-mcp-step-1.workers.dev",
			),
			// Signs sessions and encrypts Better Auth's keys. Set it with `cf workers secrets update
			// BETTER_AUTH_SECRET` in your own terminal, and in .dev.vars locally. Never commit it.
			BETTER_AUTH_SECRET: bindings.secret(),
		},
	},
}));
