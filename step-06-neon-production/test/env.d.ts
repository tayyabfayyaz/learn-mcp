import type { D1Migration } from "cloudflare:test";

// The extra bindings vitest.config.ts adds for tests only.
declare global {
	namespace Cloudflare {
		interface Env {
			TEST_MIGRATIONS: D1Migration[];
			/** The test database as a superuser, who skips row-level security, to set tests up. */
			TEST_ADMIN_URL: string;
			/** The test database as its owner. The Worker has neither of these. */
			TEST_OWNER_URL: string;
		}
	}
}
