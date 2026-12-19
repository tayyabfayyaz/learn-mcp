import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import { connect } from "./helpers/connect.ts";

// MCP spec 2026-07-28 is stateless: there is no initialize handshake, so every
// request carries its own protocol version, client info and capabilities in _meta.
const PROTOCOL_VERSION = "2026-07-28";

// /mcp needs a signed-in user from step 04 on, so every test file connects one first.
let token = "";
beforeAll(async () => {
	token = (await connect()).token;
});

interface ToolResult {
	isError?: boolean;
	content: { type: string; text: string }[];
	structuredContent?: Record<string, unknown>;
}

interface NoteShape {
	id: string;
	title: string;
	body: string;
	createdAt: string;
}

let nextId = 1;

// Calls a tool through the real Worker, as an MCP client would. The tests share
// the local KV simulation, so each test uses its own titles.
async function callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
	const response = await exports.default.fetch("http://localhost/mcp", {
		method: "POST",
		headers: {
			// A direct call into the Worker has no Host header, and the handler refuses
			// requests without one (it protects against DNS rebinding), so set it here.
			host: "localhost",
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			"mcp-protocol-version": PROTOCOL_VERSION,
			"mcp-method": "tools/call",
			"mcp-name": name,
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: nextId++,
			method: "tools/call",
			params: {
				name,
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
	const reply = (await response.json()) as { result?: ToolResult; error?: { message: string } };
	// An input that fails the schema can come back as a JSON-RPC error instead of a tool result.
	return (
		reply.result ?? { isError: true, content: [{ type: "text", text: reply.error?.message ?? "" }] }
	);
}

async function createNote(title: string, body: string): Promise<NoteShape> {
	const result = await callTool("create_note", { title, body });
	expect(result.isError).not.toBe(true);
	return (result.structuredContent as { note: NoteShape }).note;
}

describe("notes tools", () => {
	it("creates a note and reads it back in a separate request", async () => {
		const note = await createNote("Call Ali", "Ask about the March order.");
		expect(note.id).toMatch(/^[0-9a-f-]{36}$/);

		// A new request builds a new server, so this only works because the note is in KV.
		const result = await callTool("get_note", { id: note.id });
		expect(result.isError).not.toBe(true);
		expect((result.structuredContent as { note: NoteShape }).note).toEqual(note);
		expect(result.content[0]?.text).toContain("Ask about the March order.");
	});

	it("lists notes a page at a time without their text", async () => {
		await createNote("List A", "first");
		await createNote("List B", "second");
		await createNote("List C", "third");

		const first = await callTool("list_notes", { limit: 2 });
		const page = first.structuredContent as {
			notes: Partial<NoteShape>[];
			nextCursor: string | null;
		};
		expect(page.notes).toHaveLength(2);
		expect(page.notes[0]).not.toHaveProperty("body");
		expect(page.nextCursor).toBeTypeOf("string");

		const second = await callTool("list_notes", { limit: 50, cursor: page.nextCursor });
		const rest = second.structuredContent as {
			notes: Partial<NoteShape>[];
			nextCursor: string | null;
		};
		expect(rest.notes.length).toBeGreaterThan(0);
		expect(rest.nextCursor).toBeNull();
	});

	it("deletes a note, then reports it missing", async () => {
		const note = await createNote("Delete me", "temporary");

		const deleted = await callTool("delete_note", { id: note.id });
		expect(deleted.isError).not.toBe(true);
		expect(deleted.structuredContent).toEqual({ deletedId: note.id });

		const again = await callTool("delete_note", { id: note.id });
		expect(again.isError).toBe(true);
		expect(again.content[0]?.text).toContain("list_notes");

		const read = await callTool("get_note", { id: note.id });
		expect(read.isError).toBe(true);
	});

	it("rejects input that breaks the schema", async () => {
		const noTitle = await callTool("create_note", { title: "   ", body: "text" });
		expect(noTitle.isError).toBe(true);

		const tooLong = await callTool("create_note", { title: "x".repeat(121), body: "text" });
		expect(tooLong.isError).toBe(true);

		const badId = await callTool("get_note", { id: "not-a-real-id" });
		expect(badId.isError).toBe(true);

		const bigPage = await callTool("list_notes", { limit: 500 });
		expect(bigPage.isError).toBe(true);
	});
});

describe("error messages the model can act on", () => {
	it("explains a missing note and points to list_notes", async () => {
		const result = await callTool("get_note", { id: crypto.randomUUID() });
		expect(result.isError).toBe(true);
		expect(result.content[0]?.text).toMatch(/No note has the ID .* Call list_notes/);
	});

	it("says which field is wrong and how to fix it", async () => {
		const badId = await callTool("get_note", { id: "not-a-real-id" });
		expect(badId.content[0]?.text).toContain("must be a note ID from list_notes");

		const longTitle = await callTool("create_note", { title: "x".repeat(121), body: "text" });
		expect(longTitle.content[0]?.text).toContain("put the detail in body");

		const bigPage = await callTool("list_notes", { limit: 500 });
		expect(bigPage.content[0]?.text).toContain("use nextCursor");
	});
});
