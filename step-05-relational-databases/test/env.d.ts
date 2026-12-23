import type { D1Migration } from "cloudflare:test";

// The extra binding vitest.config.ts adds for tests only.
declare global {
	namespace Cloudflare {
		interface Env {
			TEST_MIGRATIONS: D1Migration[];
		}
	}
}
