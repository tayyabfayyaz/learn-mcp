import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

// Why the handler needs a factory, shown with a test-only tool. The real greet
// tool answers too fast for calls to overlap, so this tool waits 50 ms, as a
// tool waiting on KV or a database would. Nothing here ships in the Worker.

const PROTOCOL_VERSION = "2026-07-28";
const CALLS = 20;

function buildServer(): McpServer {
	const server = new McpServer({ name: "factory-isolation-test", version: "0.0.0" });
	server.registerTool(
		"slow_echo",
		{
			description: "Test only: waits 50 ms, then echoes the text back.",
			inputSchema: z.object({ text: z.string() }),
			outputSchema: z.object({ echo: z.string() }),
		},
		async ({ text }) => {
			await new Promise((resolve) => setTimeout(resolve, 50));
			return { content: [{ type: "text", text }], structuredContent: { echo: text } };
		},
	);
	return server;
}

function echoRequest(text: string, id: number): Request {
	return new Request("http://localhost/mcp", {
		method: "POST",
		headers: {
			host: "localhost",
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			"mcp-protocol-version": PROTOCOL_VERSION,
			"mcp-method": "tools/call",
			"mcp-name": "slow_echo",
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id,
			method: "tools/call",
			params: {
				name: "slow_echo",
				arguments: { text },
				_meta: {
					"io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
					"io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
					"io.modelcontextprotocol/clientCapabilities": {},
				},
			},
		}),
	});
}

// Sends CALLS overlapping requests and counts the replies that carry their own text.
async function countCorrectReplies(handler: ReturnType<typeof createMcpHandler>): Promise<number> {
	const texts = Array.from({ length: CALLS }, (_, i) => `caller ${i + 1}`);
	const responses = await Promise.all(
		texts.map((text, i) => handler.fetch(echoRequest(text, i + 1))),
	);
	let correct = 0;
	for (const [i, response] of responses.entries()) {
		if (response.status !== 200) continue;
		const body = (await response.json()) as { result?: { structuredContent?: { echo?: string } } };
		if (body.result?.structuredContent?.echo === texts[i]) correct++;
	}
	return correct;
}

describe("one McpServer per request", () => {
	it("answers every overlapping call when the factory builds a fresh server", async () => {
		const handler = createMcpHandler(buildServer);
		expect(await countCorrectReplies(handler)).toBe(CALLS);
	});

	it("fails overlapping calls when one server is shared at module level", async () => {
		// The mistake: one server built up front and handed back for every request.
		const shared = buildServer();
		const handler = createMcpHandler(() => shared);
		// A busy server refuses the calls that overlap it, so not all of them succeed.
		expect(await countCorrectReplies(handler)).toBeLessThan(CALLS);
	});
});
