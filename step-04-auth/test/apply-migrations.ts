import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// Every test file starts with Better Auth's tables in its local D1 database.
// applyD1Migrations skips migrations that are already applied, so this is safe to rerun.
await applyD1Migrations(env.AUTH_DB, env.TEST_MIGRATIONS);
