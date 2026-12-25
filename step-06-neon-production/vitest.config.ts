import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";

// pg loads its Cloudflare socket from this package, which gives Node an empty stand-in.
// With more than one test project, the test runtime looks packages up with the settings
// at the top level here, and picks the stand-in, so point it at the real file.
const pgCloudflareSocket = fileURLToPath(
	new URL("./node_modules/pg-cloudflare/dist/index.js", import.meta.url),
);

export default defineConfig({
	resolve: { alias: { "pg-cloudflare": pgCloudflareSocket } },
	test: {
		// Starts this run's own Postgres once, for both projects, and deletes it at the end.
		globalSetup: ["./test/global-setup.ts"],
		projects: [
			{
				// Everything the Worker does, tested inside the Workers runtime.
				plugins: [
					cloudflareTest(async ({ inject }) => ({
						config: true,
						miniflare: {
							// The Worker reaches the test Postgres as the connector role, never as the owner.
							hyperdrives: { HYPERDRIVE: inject("connectorUrl") },
							bindings: {
								// Tests use their own values, never the ones in .dev.vars.
								BETTER_AUTH_URL: "https://example.com",
								BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
								TEST_OWNER_URL: inject("databaseUrl"),
								TEST_ADMIN_URL: Object.assign(new URL(inject("adminDatabaseUrl")), {
									pathname: new URL(inject("databaseUrl")).pathname,
								}).href,
								// Read the D1 migrations here, in Node, so test/apply-migrations.ts can
								// apply them to the local test database inside the Workers runtime.
								TEST_MIGRATIONS: await readD1Migrations("migrations"),
							},
						},
					})),
				],
				test: {
					name: "worker",
					include: ["test/**/*.test.ts"],
					exclude: ["test/node/**"],
					setupFiles: ["./test/apply-migrations.ts"],
					// Starting the Workers runtime can take several seconds on a laptop,
					// which is longer than Vitest's 5-second default.
					testTimeout: 30_000,
				},
			},
			{
				// The migration runner is a Node script, so its tests run in Node.
				test: {
					name: "node",
					include: ["test/node/**/*.test.ts"],
					environment: "node",
					testTimeout: 30_000,
				},
			},
		],
	},
});
