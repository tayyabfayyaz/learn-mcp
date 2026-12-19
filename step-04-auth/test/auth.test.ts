import { env, exports } from "cloudflare:workers";
import { decodeJwt } from "jose";
import { describe, expect, it } from "vite-plus/test";

const ORIGIN = "https://example.com";
const RESOURCE = `${ORIGIN}/mcp`;
const ISSUER = `${ORIGIN}/api/auth`;
const REDIRECT_URI = "https://client.example/callback";

function call(path: string, init?: RequestInit): Promise<Response> {
	return exports.default.fetch(new Request(new URL(path, ORIGIN), init));
}

async function json<T>(response: Response): Promise<T> {
	expect(response.ok, `${response.status} ${await response.clone().text()}`).toBe(true);
	return (await response.json()) as T;
}

/** A PKCE verifier and its S256 challenge, as an MCP client makes them. */
async function pkce() {
	const verifier = crypto.randomUUID() + crypto.randomUUID();
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
	const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");
	return { verifier, challenge };
}

describe("discovery metadata", () => {
	it("publishes the protected resource metadata for /mcp", async () => {
		const metadata = await json<{ resource: string; authorization_servers: string[] }>(
			await call("/.well-known/oauth-protected-resource/mcp"),
		);
		expect(metadata.resource).toBe(RESOURCE);
		expect(metadata.authorization_servers).toContain(ISSUER);
	});

	it("publishes authorization server metadata that prefers CIMD and keeps DCR", async () => {
		const metadata = await json<Record<string, unknown>>(
			await call("/.well-known/oauth-authorization-server/api/auth"),
		);
		expect(metadata.issuer).toBe(ISSUER);
		expect(metadata.client_id_metadata_document_supported).toBe(true);
		expect(metadata.registration_endpoint).toBe(`${ISSUER}/oauth2/register`);
		expect(metadata.code_challenge_methods_supported).toContain("S256");
	});
});

describe("signing in through OAuth", () => {
	it("creates a personal company and issues a token bound to /mcp with the company in it", async () => {
		// 1. The client registers (the DCR fallback; CIMD would need a real HTTPS document).
		const client = await json<{ client_id: string }>(
			await call("/api/auth/oauth2/register", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					client_name: "Test client",
					redirect_uris: [REDIRECT_URI],
					token_endpoint_auth_method: "none",
				}),
			}),
		);

		// 2. The client sends the person to /authorize. With no session, they land on /login.
		const { verifier, challenge } = await pkce();
		const authorize = new URL("/api/auth/oauth2/authorize", ORIGIN);
		authorize.search = new URLSearchParams({
			response_type: "code",
			client_id: client.client_id,
			redirect_uri: REDIRECT_URI,
			scope: "openid offline_access",
			state: "state-123",
			code_challenge: challenge,
			code_challenge_method: "S256",
			resource: RESOURCE,
		}).toString();
		const toLogin = await call(authorize.pathname + authorize.search, { redirect: "manual" });
		const loginUrl = new URL(toLogin.headers.get("location") ?? "", ORIGIN);
		expect(loginUrl.pathname).toBe("/login");

		// 3. The person creates an account on /login. Better Auth continues the flow to /consent.
		const email = `user-${crypto.randomUUID()}@example.com`;
		const signUp = await call("/api/auth/sign-up/email", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				name: "Test User",
				email,
				password: "a-long-test-password",
				oauth_query: loginUrl.search.slice(1),
			}),
		});
		const signUpBody = await json<{ url: string }>(signUp);
		const cookie = signUp.headers.get("set-cookie")?.split(";")[0] ?? "";
		const consentUrl = new URL(signUpBody.url, ORIGIN);
		expect(consentUrl.pathname).toBe("/consent");

		// The first sign-up made a personal company with this user as its admin.
		const member = await env.AUTH_DB.prepare(
			`SELECT member.role, member.organizationId FROM member JOIN user ON user.id = member.userId WHERE user.email = ?`,
		)
			.bind(email)
			.first<{ role: string; organizationId: string }>();
		expect(member?.role).toBe("admin");

		// 4. The person allows access. Better Auth redirects to the client with a code.
		const consent = await json<{ url: string }>(
			await call("/api/auth/oauth2/consent", {
				method: "POST",
				// A browser sends its Origin; Better Auth refuses cookie-authenticated posts without one (CSRF).
				headers: { "content-type": "application/json", cookie, origin: ORIGIN },
				body: JSON.stringify({ accept: true, oauth_query: consentUrl.search.slice(1) }),
			}),
		);
		const callback = new URL(consent.url);
		expect(callback.origin + callback.pathname).toBe(REDIRECT_URI);
		expect(callback.searchParams.get("state")).toBe("state-123");
		const code = callback.searchParams.get("code") ?? "";

		// 5. The client trades the code for tokens.
		const tokens = await json<{ access_token: string; refresh_token?: string }>(
			await call("/api/auth/oauth2/token", {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "authorization_code",
					code,
					redirect_uri: REDIRECT_URI,
					client_id: client.client_id,
					code_verifier: verifier,
					resource: RESOURCE,
				}),
			}),
		);
		const claims = decodeJwt(tokens.access_token);
		expect(claims.iss).toBe(ISSUER);
		expect(
			claims.aud === RESOURCE || (Array.isArray(claims.aud) && claims.aud.includes(RESOURCE)),
		).toBe(true);
		expect(claims.org_id).toBe(member?.organizationId);
		expect(tokens.refresh_token).toBeTruthy();
	});
});

describe("sign-in pages", () => {
	it.each(["/login", "/consent", "/select-company"])("serves %s without caching", async (path) => {
		const response = await call(path);
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toContain("text/html");
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
	});
});
