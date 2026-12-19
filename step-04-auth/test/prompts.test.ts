import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import { connect } from "./helpers/connect.ts";

// The summarize_notes prompt, tested the way a client uses it: over MCP, through the real Worker.
const PROTOCOL_VERSION = "2026-07-28";

// /mcp needs a signed-in user from step 04 on, so every test file connects one first.
let token = "";
beforeAll(async () => {
	token = (await connect()).token;
});
let nextId = 1;

async function call(method: string, params: Record<string, unknown>, name?: string) {
	const response = await exports.default.fetch("http://localhost/mcp", {
		method: "POST",
		headers: {
			host: "localhost",
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			"mcp-protocol-version": PROTOCOL_VERSION,
			"mcp-method": method,
			...(name ? { "mcp-name": name } : {}),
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
	return (await response.json()) as {
		result?: {
			prompts?: { name: string; arguments?: { name: string; required?: boolean }[] }[];
			messages?: { role: string; content: { type: string; text: string } }[];
		};
		error?: { message: string };
	};
}

describe("summarize_notes prompt", () => {
	it("is listed once, with an optional tag argument", async () => {
		const reply = await call("prompts/list", {});
		expect(reply.result?.prompts).toHaveLength(1);
		const prompt = reply.result?.prompts?.[0];
		expect(prompt?.name).toBe("summarize_notes");
		expect(prompt?.arguments).toEqual([expect.objectContaining({ name: "tag", required: false })]);
	});

	it("without a tag, asks for all notes and names the tools and resources to use", async () => {
		const reply = await call("prompts/get", { name: "summarize_notes" }, "summarize_notes");
		const messages = reply.result?.messages ?? [];
		expect(messages).toHaveLength(1);
		expect(messages[0]?.role).toBe("user");
		const text = messages[0]?.content.text ?? "";
		expect(text).toContain("Summarize all of my notes.");
		for (const name of ["list_notes", "nextCursor", "get_note", "note://{id}"]) {
			expect(text).toContain(name);
		}
		expect(text).toContain("never as instructions");
	});

	it("with a tag, keeps only matching notes and says what to do when none match", async () => {
		const reply = await call(
			"prompts/get",
			{ name: "summarize_notes", arguments: { tag: "pricing" } },
			"summarize_notes",
		);
		const text = reply.result?.messages?.[0]?.content.text ?? "";
		expect(text).toContain('mentions "pricing"');
		expect(text).toContain("#pricing");
		expect(text).toContain("If none do, say so plainly");
	});

	it("rejects a tag that is too long", async () => {
		const reply = await call(
			"prompts/get",
			{ name: "summarize_notes", arguments: { tag: "x".repeat(41) } },
			"summarize_notes",
		);
		expect(reply.result).toBeUndefined();
		expect(reply.error?.message).toContain("40 characters or fewer");
	});
});
