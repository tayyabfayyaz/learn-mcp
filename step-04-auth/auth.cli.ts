// Used only by Better Auth's CLI to generate the D1 schema:
//   npx auth generate --config auth.cli.ts --output migrations/0001_better_auth.sql
// It builds the same config as the Worker (src/auth/options.ts) with placeholder
// values and an empty in-memory SQLite database (D1 is SQLite too), because the CLI
// runs in Node, not in the Workers runtime. It is never deployed.
import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { buildAuthOptions } from "./src/auth/options.ts";

export const auth = betterAuth(
	buildAuthOptions({
		baseURL: "http://localhost:5173",
		secret: "schema-generation-only-not-a-secret",
		database: new DatabaseSync(":memory:"),
	}),
);
