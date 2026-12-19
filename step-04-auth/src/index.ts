import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { auth } from "./auth/auth.ts";
import { resolveIdentity, toAuthInfo } from "./auth/identity.ts";
import { AUTH_BASE_PATH, MCP_PATH } from "./auth/options.ts";
import { consentPage, loginPage, selectCompanyPage } from "./auth/pages.ts";
import { createServer } from "./server.ts";

// Created once, when the Worker starts. The handler holds no request data:
// for every request it calls the factory to build a fresh McpServer.
// Never keep anything about a request in module scope (book lesson 17.4).
const mcpHandler = createMcpHandler(
	() =>
		createServer({
			// The handler's notify controls publish to its in-memory event bus. Only
			// subscriptions/listen streams open on this same handler, in this same copy of
			// the Worker, hear it. Clients connected elsewhere refresh when they next list.
			onNotesChanged: () => mcpHandler.notify.resourcesChanged(),
		}),
	{ route: MCP_PATH },
);

/** The resource every access token must be bound to: this Worker's /mcp URL. */
const MCP_RESOURCE = new URL(MCP_PATH, env.BETTER_AUTH_URL).href;

/**
 * /mcp behind sign-in. requireMcpAuth checks the bearer token's signature (against
 * Better Auth's own keys), issuer, audience (MCP_RESOURCE) and expiry. With no token,
 * or a bad one, it answers 401 with a WWW-Authenticate header whose resource_metadata
 * points to /.well-known/oauth-protected-resource/mcp, which is how Claude and
 * ChatGPT find where to sign the user in.
 */
const protectedMcp = requireMcpAuth(
	auth,
	async (request, claims) => {
		const identity = await resolveIdentity(claims, env.AUTH_DB);
		if (!identity) {
			// A valid token, but the user is no longer in the company they connected with.
			return Response.json(
				{
					jsonrpc: "2.0",
					id: null,
					error: {
						code: -32001,
						message: "You are no longer a member of this company. Reconnect to choose another one.",
					},
				},
				{ status: 403 },
			);
		}
		const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
		// The handler passes authInfo through, unchanged, to every tool handler (ctx.http.authInfo).
		return mcpHandler.fetch(request, {
			authInfo: toAuthInfo(token, claims, MCP_RESOURCE, identity),
		});
	},
	{ resource: MCP_RESOURCE },
);

export default {
	fetch(request): Promise<Response> | Response {
		const { pathname } = new URL(request.url);

		if (pathname === MCP_PATH) {
			return protectedMcp(request);
		}

		// Better Auth: sign-in, the OAuth endpoints (authorize, token, consent, register),
		// the JWT keys, and the discovery documents clients read after a 401:
		// /.well-known/oauth-protected-resource/mcp and /.well-known/oauth-authorization-server/api/auth.
		if (pathname.startsWith(`${AUTH_BASE_PATH}/`) || pathname.startsWith("/.well-known/")) {
			return auth.handler(request);
		}

		// The pages the OAuth flow sends a person to.
		if (request.method === "GET") {
			if (pathname === "/login") return loginPage();
			if (pathname === "/consent") return consentPage();
			if (pathname === "/select-company") return selectCompanyPage();
		}

		return new Response("Not found. The MCP endpoint is /mcp.", { status: 404 });
	},
} satisfies ExportedHandler<Env>;
