import { exports } from "cloudflare:workers";
import { expect } from "vite-plus/test";
import type { Connection } from "./connect.ts";

const PROTOCOL_VERSION = "2026-07-28";
let nextId = 1;

export interface ToolResult {
	isError?: boolean;
	content: { type: string; text: string }[];
	structuredContent?: Record<string, unknown>;
}

/** Sends one MCP request to the real Worker as a signed-in user and returns its result. */
export async function rpc<T>(
	who: Connection,
	method: string,
	params: Record<string, unknown> = {},
): Promise<T> {
	const response = await exports.default.fetch("http://localhost/mcp", {
		method: "POST",
		headers: {
			host: "localhost",
			authorization: `Bearer ${who.token}`,
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			"mcp-protocol-version": PROTOCOL_VERSION,
			"mcp-method": method,
			...(typeof params.name === "string" && { "mcp-name": params.name }),
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: nextId++,
			method,
			params: {
				...params,
				_meta: {
					"io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
					"io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
					"io.modelcontextprotocol/clientCapabilities": {},
				},
			},
		}),
	});
	expect(response.status, await response.clone().text()).toBe(200);
	return ((await response.json()) as { result: T }).result;
}

export function callTool(
	who: Connection,
	name: string,
	args: Record<string, unknown> = {},
): Promise<ToolResult> {
	return rpc<ToolResult>(who, "tools/call", { name, arguments: args });
}
