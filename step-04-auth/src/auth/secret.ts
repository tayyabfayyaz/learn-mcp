/**
 * Checks BETTER_AUTH_SECRET before Better Auth uses it.
 *
 * The secret signs session cookies and OAuth state, and encrypts the private
 * keys that sign access tokens. Better Auth only logs a warning for a short or
 * placeholder secret; we refuse to start instead, so a weak secret can never
 * reach production. The error names the problem but never prints the value.
 */
const MIN_SECRET_LENGTH = 32;
const PLACEHOLDER = "replace-with-a-long-random-string";

export function requireStrongSecret(secret: string | undefined): string {
	if (!secret) {
		throw new Error(
			"BETTER_AUTH_SECRET is not set. Put one in .dev.vars for local work, and set it on the deployed Worker.",
		);
	}
	if (secret === PLACEHOLDER) {
		throw new Error(
			"BETTER_AUTH_SECRET is still the placeholder from .dev.vars.example. Generate a random one.",
		);
	}
	if (secret.length < MIN_SECRET_LENGTH) {
		throw new Error(
			`BETTER_AUTH_SECRET is too short (${secret.length} characters). Use at least ${MIN_SECRET_LENGTH} random characters.`,
		);
	}
	return secret;
}
