import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

// MCP spec 2026-07-28 is stateless: there is no initialize handshake, so every
// request carries its own protocol version, client info and capabilities in _meta.
const PROTOCOL_VERSION = "2026-07-28";

// The parts of a tools/call reply that these tests look at.
interface ToolReply {
	result: {
		isError?: boolean;
		content: { type: string; text: string }[];
		structuredContent?: { timezone: string; iso: string; local: string };
	};
}

// Calls get_time through the real Worker, as an MCP client would.
async function callGetTime(args: { timezone?: string }): Promise<ToolReply["result"]> {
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
			"mcp-name": "get_time",
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: {
				name: "get_time",
				arguments: args,
				_meta: {
					"io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
					"io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
					"io.modelcontextprotocol/clientCapabilities": {},
				},
			},
		}),
	});
	expect(response.status, await response.clone().text()).toBe(200);
	const reply = (await response.json()) as ToolReply;
	return reply.result;
}

describe("get_time", () => {
	it("gives the time in the requested time zone", async () => {
		const result = await callGetTime({ timezone: "Asia/Karachi" });

		expect(result.isError).not.toBe(true);
		expect(result.structuredContent?.timezone).toBe("Asia/Karachi");
		expect(result.content[0]?.text).toContain("(Asia/Karachi)");
		// The time itself changes on every run, so only check that it is a real date.
		// Date.parse returns NaN for text that isn't one.
		expect(Date.parse(result.structuredContent?.iso ?? "")).not.toBeNaN();
	});

	it("uses UTC when no time zone is given", async () => {
		const result = await callGetTime({});

		expect(result.isError).not.toBe(true);
		expect(result.structuredContent?.timezone).toBe("UTC");
		// The formatted time already ends in "UTC", so it must not be repeated as "UTC (UTC)".
		expect(result.content[0]?.text).not.toContain("(UTC)");
	});

	it("explains the problem when the time zone doesn't exist", async () => {
		const result = await callGetTime({ timezone: "Mars/Base" });

		// A tool error is still a normal 200 reply. isError and a clear message let
		// the model correct the zone and try again.
		expect(result.isError).toBe(true);
		expect(result.content[0]?.text).toContain("not a valid IANA time zone");
	});
});
