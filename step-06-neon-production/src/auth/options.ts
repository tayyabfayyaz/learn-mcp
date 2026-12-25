import type { BetterAuthOptions } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { fetchClientMetadataResource } from "./cimd-fetch.ts";

export interface AuthSettings {
	/** This Worker's public origin, for example https://learn-mcp-step-06.<you>.workers.dev */
	baseURL: string;
	/** Signs sessions and encrypts the JWT signing keys. */
	secret: string;
	/** The D1 database for sign-in data (the CLI passes an in-memory SQLite database instead). */
	database: BetterAuthOptions["database"];
}

/** Where Better Auth's own routes live. Everything else in the Worker is ours. */
export const AUTH_BASE_PATH = "/api/auth";
/** The MCP endpoint. Every access token is bound to this exact URL. */
export const MCP_PATH = "/mcp";

/**
 * Builds Better Auth's configuration. It is a function, not a module-level object,
 * so the Worker (auth.ts) and the schema generator (auth.cli.ts) share one config
 * without the generator needing the Workers runtime.
 */
export function buildAuthOptions({ baseURL, secret, database }: AuthSettings) {
	return {
		// The Worker's origin. Better Auth adds basePath, so the OAuth issuer is <origin>/api/auth.
		baseURL,
		basePath: AUTH_BASE_PATH,
		secret,
		// Better Auth talks to D1 directly through the binding. No ORM.
		database,

		// Users sign in with an email and a password. Better Auth hashes passwords with scrypt.
		emailAndPassword: {
			enabled: true,
			// We send no email in this step, so accounts can't be verified by email yet.
			requireEmailVerification: false,
			// Signing up signs you in, so the OAuth flow carries on without a second form.
			autoSignIn: true,
		},

		// The client's IP address, for rate limiting and session records. Cloudflare sets
		// cf-connecting-ip on every request and overwrites any value a client sends, so it
		// can't be faked. Better Auth's default, x-forwarded-for, can be set by anyone, which
		// would let an attacker dodge the rate limit by sending a new address each time.
		advanced: {
			ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
		},

		// Limits how fast one IP address can call the auth endpoints, to slow down password
		// guessing and mass sign-ups. Better Auth turns this on only when NODE_ENV is
		// "production", which a Worker doesn't promise, so we switch it on ourselves. The
		// counters live in D1 (the rateLimit table): in memory, each copy of the Worker would
		// keep its own count and an attacker would get a fresh limit from every copy.
		rateLimit: {
			enabled: true,
			storage: "database",
			// Everything else under /api/auth: 100 requests per 10 seconds per IP.
			window: 10,
			max: 100,
			customRules: {
				// Password guessing: 5 attempts a minute per IP.
				"/sign-in/email": { window: 60, max: 5 },
				// Mass account creation: 5 sign-ups a minute per IP.
				"/sign-up/email": { window: 60, max: 5 },
				// Anyone can register a client (DCR is unauthenticated), so cap it too.
				"/oauth2/register": { window: 60, max: 10 },
			},
		},

		databaseHooks: {
			session: {
				create: {
					// Runs whenever someone signs in (or signs up, which signs them in).
					// Every user belongs to a company: on a first sign-in we create a personal
					// company with the user as its admin. Then the session starts in the user's
					// company, and the OAuth flow puts that company in the token (see postLogin
					// and customAccessTokenClaims below). We do this here rather than when the
					// user is created, because Better Auth may create the session first.
					before: async (session, ctx) => {
						if (!ctx || session.activeOrganizationId) return;
						const { adapter, internalAdapter } = ctx.context;
						let membership = await adapter.findOne<{ organizationId: string }>({
							model: "member",
							where: [{ field: "userId", value: session.userId }],
						});
						if (!membership) {
							const user = await internalAdapter.findUserById(session.userId);
							const now = new Date();
							const company = await adapter.create<Record<string, unknown>, { id: string }>({
								model: "organization",
								data: {
									name: `${user?.name || user?.email || "My"}'s company`,
									// A unique, URL-safe handle. The user ID keeps it unique.
									slug: `personal-${session.userId}`.toLowerCase(),
									createdAt: now,
								},
							});
							membership = await adapter.create<
								Record<string, unknown>,
								{ organizationId: string }
							>({
								model: "member",
								data: {
									organizationId: company.id,
									userId: session.userId,
									role: "admin",
									createdAt: now,
								},
							});
						}
						return { data: { ...session, activeOrganizationId: membership.organizationId } };
					},
				},
			},
		},

		plugins: [
			// Companies (tenants), members and roles. Better Auth's default roles are owner,
			// admin and member; we only use admin and member.
			organization({
				// Whoever creates a company becomes its admin (Better Auth's default is "owner").
				creatorRole: "admin",
			}),

			// Signs access tokens as JWTs and publishes the public keys at /api/auth/jwks, so
			// /mcp can verify a token without a database call.
			jwt(),

			// The OAuth 2.1 authorization server for MCP clients. It is built on
			// @better-auth/oauth-provider, so we don't add oauthProvider() as well.
			mcp({
				// The protected resource. Tokens are audience-bound to it (RFC 8707), and it is
				// published in /.well-known/oauth-protected-resource (RFC 9728).
				resource: new URL(MCP_PATH, baseURL).href,
				// Our own pages: the sign-in form, the "allow this app?" screen, and a page to
				// choose a company if a session has none.
				loginPage: "/login",
				consentPage: "/consent",
				postLogin: {
					page: "/select-company",
					// Send the user to /select-company only when no company is chosen yet.
					shouldRedirect: ({ session }) => !session.activeOrganizationId,
					// Consent, and so each token, is tied to the chosen company.
					consentReferenceId: ({ session }) => {
						const orgId = session.activeOrganizationId;
						if (typeof orgId !== "string" || !orgId) {
							throw new Error("Choose a company before connecting.");
						}
						return orgId;
					},
				},
				// Put the company the user connected with into the access token. The server
				// never takes a company from a tool argument; it reads this verified claim.
				customAccessTokenClaims: ({ referenceId }) => (referenceId ? { org_id: referenceId } : {}),
				// Dynamic Client Registration, kept only as the fallback the 2026-07-28 spec still
				// allows for clients that don't support Client ID Metadata Documents yet. Clients
				// register without a session (they haven't signed anyone in yet), and PKCE stays required.
				allowDynamicClientRegistration: true,
				allowUnauthenticatedClientRegistration: true,
			}),

			// Client ID Metadata Documents: the preferred way for Claude and ChatGPT to identify
			// themselves. Their client_id is an HTTPS URL to a JSON description, which we fetch.
			cimd({
				fetchClientMetadataResource,
				// Apply the MCP 2026-07-28 rules (client_name and redirect_uris are required).
				metadataProfile: "mcp-2026-07-28",
			}),
		],
	} satisfies BetterAuthOptions;
}
