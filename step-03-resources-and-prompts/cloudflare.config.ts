import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live while they are graded.
		name: "learn-mcp-step-03",
		// Today's date in UTC (a local date ahead of UTC is rejected). No nodejs_compat flag:
		// Node.js compatibility is on by default for dates from 2026-08-04.
		compatibilityDate: "2026-12-17",
		entrypoint,
		env: {
			// The notes live in Workers KV, which every copy of the Worker can read.
			// Step 03 has its own namespace (learn-mcp-step-03-notes), never step 02's or step 04's.
			// Paste the id that `cf kv namespaces create --title learn-mcp-step-03-notes` prints.
			// Local dev and tests use a local simulation of KV and don't need it.
			NOTES: bindings.kv({ id: "153883b6c8274c3aaeef1d7fa8af018c" }),
		},
	},
});
