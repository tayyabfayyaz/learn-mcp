import { env, exports } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import {
	type Identity,
	requireIdentity,
	resolveIdentity,
	toAuthInfo,
} from "../src/auth/identity.ts";
import { connect } from "./helpers/connect.ts";

const PROTOCOL_VERSION = "2026-07-28";

function toolsList(token?: string): Request {
	return new Request("http://localhost/mcp", {
		method: "POST",
		headers: {
			host: "localhost",
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			"mcp-protocol-version": PROTOCOL_VERSION,
			"mcp-method": "tools/list",
			...(token ? { authorization: `Bearer ${token}` } : {}),
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/list",
			params: {
				_meta: {
					"io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
					"io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
					"io.modelcontextprotocol/clientCapabilities": {},
				},
			},
		}),
	});
}

describe("/mcp requires a valid token", () => {
	it("answers 401 with discovery info when there is no token", async () => {
		const response = await exports.default.fetch(toolsList());
		expect(response.status).toBe(401);
		const challenge = response.headers.get("www-authenticate") ?? "";
		expect(challenge).toMatch(/^Bearer /);
		// Claude and ChatGPT follow this link to find the authorization server.
		expect(challenge).toContain(
			'resource_metadata="https://example.com/.well-known/oauth-protected-resource/mcp"',
		);
	});

	it("answers 401 for a token it did not issue", async () => {
		const response = await exports.default.fetch(toolsList("not-a-real-token"));
		expect(response.status).toBe(401);
		expect(response.headers.get("www-authenticate")).toContain("invalid_token");
	});

	it("serves a signed-in user", async () => {
		const { token } = await connect();
		const response = await exports.default.fetch(toolsList(token));
		expect(response.status).toBe(200);
	});

	it("refuses a user removed from the company on their very next call", async () => {
		const { token, userId, orgId } = await connect();
		await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?")
			.bind(userId, orgId)
			.run();
		const response = await exports.default.fetch(toolsList(token));
		expect(response.status).toBe(403);
	});
});

describe("identity", () => {
	it("reads the role from the member table on every request, so a demotion counts at once", async () => {
		const { userId, orgId } = await connect();
		const claims = { sub: userId, org_id: orgId };
		expect(await resolveIdentity(claims, env.AUTH_DB)).toEqual({ userId, orgId, role: "admin" });

		await env.AUTH_DB.prepare(
			"UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?",
		)
			.bind(userId, orgId)
			.run();
		expect((await resolveIdentity(claims, env.AUTH_DB))?.role).toBe("member");
	});

	it("rejects tokens without a company claim", async () => {
		const { userId } = await connect();
		expect(await resolveIdentity({ sub: userId }, env.AUTH_DB)).toBeNull();
	});

	it("reaches tool handlers through the request's authInfo", async () => {
		// The same call index.ts makes: handler.fetch(request, { authInfo }).
		const identity: Identity = { userId: "user-1", orgId: "org-1", role: "member" };
		const handler = createMcpHandler(() => {
			const server = new McpServer({ name: "identity-probe", version: "1.0.0" });
			server.registerTool(
				"whoami",
				{ description: "Test only.", inputSchema: z.object({}) },
				async (_args, ctx) => ({
					content: [{ type: "text", text: JSON.stringify(requireIdentity(ctx)) }],
				}),
			);
			return server;
		});
		const request = new Request("http://localhost/mcp", {
			method: "POST",
			headers: {
				host: "localhost",
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				"mcp-protocol-version": PROTOCOL_VERSION,
				"mcp-method": "tools/call",
				"mcp-name": "whoami",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: {
					name: "whoami",
					arguments: {},
					_meta: {
						"io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
						"io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
						"io.modelcontextprotocol/clientCapabilities": {},
					},
				},
			}),
		});
		const response = await handler.fetch(request, {
			authInfo: toAuthInfo("token", { azp: "client" }, "https://example.com/mcp", identity),
		});
		const body = (await response.json()) as { result: { content: { text: string }[] } };
		expect(JSON.parse(body.result.content[0].text)).toEqual(identity);
	});
});
