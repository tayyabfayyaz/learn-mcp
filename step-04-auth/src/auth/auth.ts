import { env } from "cloudflare:workers";
import { betterAuth } from "better-auth";
import { buildAuthOptions } from "./options.ts";
import { requireStrongSecret } from "./secret.ts";

/**
 * The Worker's Better Auth instance, created once when the Worker starts.
 * It holds configuration, not request data: every user, session and client
 * lives in D1 (env.AUTH_DB), never in this module.
 */
export const auth = betterAuth(
	buildAuthOptions({
		baseURL: env.BETTER_AUTH_URL,
		// Refuse to start with a missing, placeholder or short secret.
		secret: requireStrongSecret(env.BETTER_AUTH_SECRET),
		database: env.AUTH_DB,
	}),
);
