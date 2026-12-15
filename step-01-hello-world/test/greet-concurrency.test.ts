import { exports } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";

// MCP spec 2026-07-28 is stateless: there is no initialize handshake, so every
// request carries its own protocol version, client info and capabilities in _meta.
const PROTOCOL_VERSION = "2026-07-28";

async function callGreet(name: string, id: number): Promise<unknown> {
	const response = await exports.default.fetch("http://localhost/mcp", {
		method: "POST",
		headers: {
			// A direct call into the Worker has no Host header, and the handler refuses
			// requests without one (it protects against DNS rebinding), so set it here.
			host: "localhost",
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			"mcp-protocol-version": PROTOCOL_VERSION,
			"mcp-method": "tools/call",
			"mcp-name": "greet",
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id,
			method: "tools/call",
			params: {
				name: "greet",
				arguments: { name },
				_meta: {
					"io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
					"io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
					"io.modelcontextprotocol/clientCapabilities": {},
				},
			},
		}),
	});
	expect(response.status, await response.clone().text()).toBe(200);
	return response.json();
}

it("keeps 20 concurrent greet calls separate", async () => {
	const names = Array.from({ length: 20 }, (_, i) => `Person ${i + 1}`);

	// Fire all 20 at once, so they overlap inside the same Worker isolate.
	const replies = await Promise.all(names.map((name, i) => callGreet(name, i + 1)));

	replies.forEach((reply, i) => {
		const expected = `Hello, ${names[i]}! Welcome to Stockroom's MCP server.`;
		// Each reply must answer its own request id with its own name, never another caller's.
		expect(reply).toMatchObject({
			jsonrpc: "2.0",
			id: i + 1,
			result: { structuredContent: { greeting: expected } },
		});
	});
});
