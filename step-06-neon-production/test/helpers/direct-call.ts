import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { toAuthInfo } from "../../src/auth/identity.ts";
import { createForTenant } from "../../src/db/client.ts";
import { registerSalesTools } from "../../src/server.ts";
import type { ToolResult } from "./call-tool.ts";

/** What a tool handler gets when a signed-in member of this company calls it. */
export const contextFor = (orgId: string) => ({
	http: {
		authInfo: toAuthInfo("token", { azp: "client" }, "https://example.com/mcp", {
			userId: "user-1",
			orgId,
			role: "member",
		}),
	},
});

/**
 * Calls one sales tool as a company, with a database address the test chooses. It skips
 * sign-in and nothing else: the tools are the ones that the real server registers.
 */
export async function callDirectly(
	databaseUrl: string,
	orgId: string,
	name: string,
	args: Record<string, unknown>,
): Promise<ToolResult> {
	const handler = createMcpHandler(() => {
		const server = new McpServer({ name: "direct-call-test", version: "0.0.0" });
		registerSalesTools(server, createForTenant(databaseUrl));
		return server;
	});
	const response = await handler.fetch(
		new Request("http://localhost/mcp", {
			method: "POST",
			headers: {
				host: "localhost",
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				"mcp-protocol-version": "2026-07-28",
				"mcp-method": "tools/call",
				"mcp-name": name,
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: {
					name,
					arguments: args,
					_meta: {
						"io.modelcontextprotocol/protocolVersion": "2026-07-28",
						"io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
						"io.modelcontextprotocol/clientCapabilities": {},
					},
				},
			}),
		}),
		{ authInfo: contextFor(orgId).http.authInfo },
	);
	return ((await response.json()) as { result: ToolResult }).result;
}
