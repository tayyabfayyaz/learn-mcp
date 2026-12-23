import { exports } from "cloudflare:workers";

const ORIGIN = "https://example.com";
const RESOURCE = `${ORIGIN}/mcp`;
const REDIRECT_URI = "https://client.example/callback";

export interface Connection {
	/** A real access token for /mcp, issued by Better Auth. */
	token: string;
	email: string;
	userId: string;
	orgId: string;
}

/**
 * A made-up client IP for one test user. Cloudflare sets cf-connecting-ip on every
 * real request, and the auth rate limit counts per IP, so giving each test user its
 * own address keeps tests from sharing (and using up) one limit.
 */
export function testIp(): string {
	const [a, b] = crypto.getRandomValues(new Uint8Array(2));
	return `198.18.${a}.${b}`;
}

function call(path: string, init: RequestInit = {}, ip = testIp()): Promise<Response> {
	const headers = new Headers(init.headers);
	headers.set("cf-connecting-ip", ip);
	return exports.default.fetch(new Request(new URL(path, ORIGIN), { ...init, headers }));
}

async function json<T>(response: Response): Promise<T> {
	if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
	return (await response.json()) as T;
}

/**
 * Signs a brand-new user up through the real OAuth flow, as Claude or ChatGPT
 * would (register, authorize, sign up, consent, token), and returns their token.
 * test/auth.test.ts walks through the same flow step by step.
 */
export async function connect(): Promise<Connection> {
	const ip = testIp();
	const send = (path: string, init?: RequestInit) => call(path, init, ip);
	const client = await json<{ client_id: string }>(
		await send("/api/auth/oauth2/register", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				client_name: "Test client",
				redirect_uris: [REDIRECT_URI],
				token_endpoint_auth_method: "none",
			}),
		}),
	);

	const verifier = crypto.randomUUID() + crypto.randomUUID();
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
	const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");
	const query = new URLSearchParams({
		response_type: "code",
		client_id: client.client_id,
		redirect_uri: REDIRECT_URI,
		scope: "openid offline_access",
		state: "s",
		code_challenge: challenge,
		code_challenge_method: "S256",
		resource: RESOURCE,
	});
	const toLogin = await send(`/api/auth/oauth2/authorize?${query}`, { redirect: "manual" });
	const loginUrl = new URL(toLogin.headers.get("location") ?? "", ORIGIN);

	const email = `user-${crypto.randomUUID()}@example.com`;
	const signUp = await send("/api/auth/sign-up/email", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			name: "Test User",
			email,
			password: "a-long-test-password",
			oauth_query: loginUrl.search.slice(1),
		}),
	});
	const consentUrl = new URL((await json<{ url: string }>(signUp)).url, ORIGIN);
	const cookie = signUp.headers.get("set-cookie")?.split(";")[0] ?? "";

	const consent = await json<{ url: string }>(
		await send("/api/auth/oauth2/consent", {
			method: "POST",
			headers: { "content-type": "application/json", cookie, origin: ORIGIN },
			body: JSON.stringify({ accept: true, oauth_query: consentUrl.search.slice(1) }),
		}),
	);
	const code = new URL(consent.url).searchParams.get("code") ?? "";

	const tokens = await json<{ access_token: string }>(
		await send("/api/auth/oauth2/token", {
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
	const payload = JSON.parse(
		atob(tokens.access_token.split(".")[1].replaceAll("-", "+").replaceAll("_", "/")),
	) as {
		sub: string;
		org_id: string;
	};
	return { token: tokens.access_token, email, userId: payload.sub, orgId: payload.org_id };
}
