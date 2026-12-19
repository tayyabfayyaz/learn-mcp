import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
	plugins: [
		cloudflareTest(async () => ({
			config: true,
			miniflare: {
				bindings: {
					// Tests use their own values, never the ones in .dev.vars.
					BETTER_AUTH_URL: "https://example.com",
					BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
					// Read the D1 migrations here, in Node, so test/apply-migrations.ts can
					// apply them to the local test database inside the Workers runtime.
					TEST_MIGRATIONS: await readD1Migrations("migrations"),
				},
			},
		})),
	],
	test: {
		setupFiles: ["./test/apply-migrations.ts"],
		// Starting the Workers runtime can take several seconds on a laptop,
		// which is longer than Vitest's 5-second default.
		testTimeout: 30_000,
	},
});
