import { exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { fetchClientMetadataResource } from "../src/auth/cimd-fetch.ts";
import { requireStrongSecret } from "../src/auth/secret.ts";
import { connect, testIp } from "./helpers/connect.ts";

// The step 04 security review, kept as tests so a later change can't quietly undo it.
const ORIGIN = "https://example.com";
const EVIL = "https://evil.example";
const METADATA_URL = "https://client.example/oauth/client.json";

function call(path: string, init: RequestInit = {}): Promise<Response> {
	return exports.default.fetch(new Request(new URL(path, ORIGIN), init));
}

describe("CIMD fetcher", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	// Stands in for the network: every fetch answers with this status.
	function answerWith(status: number, headers: HeadersInit = {}) {
		return vi
			.spyOn(globalThis, "fetch")
			.mockResolvedValue(new Response(status === 200 ? "{}" : null, { status, headers }));
	}

	for (const status of [301, 302, 303, 307, 308]) {
		it(`refuses a ${status} redirect`, async () => {
			answerWith(status, { location: "https://169.254.169.254/latest/meta-data" });
			await expect(fetchClientMetadataResource(METADATA_URL, {})).rejects.toThrow(
				`redirected (HTTP ${status})`,
			);
		});
	}

	it("lets 304 Not Modified through, so a cached document can be revalidated", async () => {
		const fetchSpy = answerWith(304, { etag: '"v1"' });
		const response = await fetchClientMetadataResource(METADATA_URL, {
			headers: { "if-none-match": '"v1"' },
		});
		expect(response.status).toBe(304);
		// The conditional header reaches the network unchanged.
		const init = fetchSpy.mock.calls[0]?.[1];
		expect(new Headers(init?.headers).get("if-none-match")).toBe('"v1"');
	});

	it("passes a 200 through and never lets fetch follow redirects itself", async () => {
		const fetchSpy = answerWith(200, { "content-type": "application/json" });
		// Even if a caller asks to follow redirects, the fetcher overrides it.
		const response = await fetchClientMetadataResource(METADATA_URL, { redirect: "follow" });
		expect(response.status).toBe(200);
		expect(fetchSpy.mock.calls[0]?.[1]?.redirect).toBe("manual");
	});

	for (const [why, url] of [
		["plain http", "http://client.example/client.json"],
		["credentials in the URL", "https://user:pass@client.example/client.json"],
		["localhost", "https://localhost/client.json"],
		["a private address", "https://10.0.0.5/client.json"],
		["the cloud metadata address", "https://169.254.169.254/client.json"],
	]) {
		it(`refuses ${why} without fetching`, async () => {
			const fetchSpy = answerWith(200);
			await expect(fetchClientMetadataResource(url, {})).rejects.toThrow();
			expect(fetchSpy).not.toHaveBeenCalled();
		});
	}
});

describe("access token validation on /mcp", () => {
	const b64url = (value: object) =>
		btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
	const decode = (part: string) =>
		JSON.parse(atob(part.replaceAll("-", "+").replaceAll("_", "/"))) as Record<string, unknown>;

	async function statusWith(token: string): Promise<number> {
		const response = await call("/mcp", {
			method: "POST",
			headers: {
				host: "example.com",
				authorization: `Bearer ${token}`,
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: "{}",
		});
		return response.status;
	}

	it("rejects a token whose claims were changed, an unsigned token and one for another audience", async () => {
		const { token } = await connect();
		const [header, payload, signature] = token.split(".");
		const claims = decode(payload);
		// Pretend to belong to another company: the signature no longer matches.
		expect(
			await statusWith(`${header}.${b64url({ ...claims, org_id: "another" })}.${signature}`),
		).toBe(401);
		// alg "none": a token with no signature at all.
		expect(await statusWith(`${b64url({ alg: "none", typ: "JWT" })}.${payload}.`)).toBe(401);
		// A token meant for a different MCP server.
		expect(
			await statusWith(
				`${header}.${b64url({ ...claims, aud: "https://other.example/mcp" })}.${signature}`,
			),
		).toBe(401);
	});

	it("issues short-lived tokens bound to /mcp", async () => {
		const { token } = await connect();
		const claims = decode(token.split(".")[1]);
		// With the openid scope, Better Auth also adds its own userinfo endpoint as an audience.
		expect([claims.aud].flat()).toContain(`${ORIGIN}/mcp`);
		expect(Number(claims.exp) - Number(claims.iat)).toBeLessThanOrEqual(3600);
	});
});

describe("redirect URIs", () => {
	async function register(redirectUris: string[]): Promise<Response> {
		return call("/api/auth/oauth2/register", {
			method: "POST",
			headers: { "content-type": "application/json", "cf-connecting-ip": testIp() },
			body: JSON.stringify({
				client_name: "Test client",
				redirect_uris: redirectUris,
				token_endpoint_auth_method: "none",
			}),
		});
	}

	async function authorize(clientId: string, redirectUri: string): Promise<string> {
		const query = new URLSearchParams({
			response_type: "code",
			client_id: clientId,
			redirect_uri: redirectUri,
			scope: "openid",
			state: "s",
			code_challenge: "x".repeat(43),
			code_challenge_method: "S256",
			resource: `${ORIGIN}/mcp`,
		});
		const response = await call(`/api/auth/oauth2/authorize?${query}`, { redirect: "manual" });
		return response.headers.get("location") ?? "";
	}

	for (const uri of [
		"http://evil.example/cb",
		"javascript:alert(1)",
		"https://good.example/cb#x",
	]) {
		it(`won't register ${uri}`, async () => {
			expect((await register([uri])).status).toBe(400);
		});
	}

	it("sends the code only to the exact registered URI", async () => {
		const { client_id } = (await (await register(["https://good.example/cb"])).json()) as {
			client_id: string;
		};
		expect(await authorize(client_id, "https://good.example/cb")).toMatch(/^\/login\?/);
		for (const other of [
			`${EVIL}/cb`,
			"https://good.example/cb?extra=1",
			"https://good.example/cb/../steal",
		]) {
			expect(await authorize(client_id, other)).toContain("error=invalid_redirect");
		}
	});

	it("treats a * in a registered URI as text, not a wildcard", async () => {
		const { client_id } = (await (await register(["https://*.example/cb"])).json()) as {
			client_id: string;
		};
		expect(await authorize(client_id, `${EVIL}/cb`)).toContain("error=invalid_redirect");
	});
});

describe("CORS and cross-site requests", () => {
	it("gives no other website permission to read /mcp or the auth API", async () => {
		for (const path of [
			"/mcp",
			"/api/auth/get-session",
			"/.well-known/oauth-protected-resource/mcp",
		]) {
			const response = await call(path, { headers: { host: "example.com", origin: EVIL } });
			expect(response.headers.get("access-control-allow-origin"), path).toBeNull();
			expect(response.headers.get("access-control-allow-credentials"), path).toBeNull();
		}
	});

	it("refuses a sign-in posted from another website", async () => {
		const response = await call("/api/auth/sign-in/email", {
			method: "POST",
			headers: { "content-type": "application/json", origin: EVIL, "cf-connecting-ip": testIp() },
			body: JSON.stringify({ email: "someone@example.com", password: "a-long-test-password" }),
		});
		expect(response.status).toBe(403);
	});
});

describe("rate limits", () => {
	async function wrongSignIn(ip: string): Promise<number> {
		const response = await call("/api/auth/sign-in/email", {
			method: "POST",
			headers: { "content-type": "application/json", "cf-connecting-ip": ip },
			body: JSON.stringify({ email: "nobody@example.com", password: "a-wrong-password" }),
		});
		return response.status;
	}

	it("blocks a sixth sign-in attempt in a minute from one IP, but not other IPs", async () => {
		const ip = testIp();
		for (let i = 0; i < 5; i++) expect(await wrongSignIn(ip)).toBe(401);
		expect(await wrongSignIn(ip)).toBe(429);
		expect(await wrongSignIn(testIp())).toBe(401);
	});

	it("can't be dodged by sending a fake x-forwarded-for", async () => {
		const ip = testIp();
		for (let i = 0; i < 5; i++) await wrongSignIn(ip);
		const response = await call("/api/auth/sign-in/email", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"cf-connecting-ip": ip,
				"x-forwarded-for": testIp(),
			},
			body: JSON.stringify({ email: "nobody@example.com", password: "a-wrong-password" }),
		});
		expect(response.status).toBe(429);
	});
});

describe("BETTER_AUTH_SECRET", () => {
	it("refuses a missing, placeholder or short secret without printing it", () => {
		expect(() => requireStrongSecret(undefined)).toThrow("not set");
		expect(() => requireStrongSecret("replace-with-a-long-random-string")).toThrow("placeholder");
		expect(() => requireStrongSecret("short-secret-123")).toThrow(/too short \(16 characters\)/);
		// The message names the problem but never the value.
		expect(() => requireStrongSecret("short-secret-123")).toThrow(
			expect.objectContaining({ message: expect.not.stringContaining("short-secret-123") }),
		);
	});

	it("accepts a long random secret", () => {
		const secret = "a".repeat(8) + crypto.randomUUID() + crypto.randomUUID();
		expect(requireStrongSecret(secret)).toBe(secret);
	});
});
