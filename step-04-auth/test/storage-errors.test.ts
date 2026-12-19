import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { describe, expect, it } from "vite-plus/test";
import { toAuthInfo } from "../src/auth/identity.ts";
import { registerCreateNote } from "../src/tools/create-note.ts";
import { registerDeleteNote } from "../src/tools/delete-note.ts";
import { registerGetNote } from "../src/tools/get-note.ts";
import { registerListNotes } from "../src/tools/list-notes.ts";

// What the model sees when KV itself fails. The real KV can't be made to fail on
// demand, so these tests hand the tools a stand-in namespace whose every call throws.
const PROTOCOL_VERSION = "2026-07-28";

const failingKv = new Proxy(
	{},
	{
		get: () => () => Promise.reject(new Error("KV is unavailable")),
	},
) as KVNamespace;

// Counts list-changed notifications: a failed write must not send one.
let notesChanged = 0;
const onNotesChanged = () => {
	notesChanged++;
};

const handler = createMcpHandler(() => {
	const server = new McpServer({ name: "storage-errors-test", version: "0.0.0" });
	registerListNotes(server, failingKv);
	registerGetNote(server, failingKv);
	registerCreateNote(server, failingKv, onNotesChanged);
	registerDeleteNote(server, failingKv, onNotesChanged);
	return server;
});

// The tools read the caller from the request's authInfo, as index.ts passes it.
const authInfo = toAuthInfo("token", { azp: "client" }, "https://example.com/mcp", {
	userId: "user-1",
	orgId: "org-1",
	role: "member",
});

async function callTool(name: string, args: Record<string, unknown>) {
	const response = await handler.fetch(
		new Request("http://localhost/mcp", {
			method: "POST",
			headers: {
				host: "localhost",
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				"mcp-protocol-version": PROTOCOL_VERSION,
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
						"io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
						"io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
						"io.modelcontextprotocol/clientCapabilities": {},
					},
				},
			}),
		}),
		{ authInfo },
	);
	expect(response.status).toBe(200);
	const body = (await response.json()) as {
		result: { isError?: boolean; content: { text: string }[] };
	};
	return body.result;
}

describe("when KV fails", () => {
	const id = crypto.randomUUID();
	const calls: [string, Record<string, unknown>][] = [
		["list_notes", {}],
		["get_note", { id }],
		["create_note", { title: "t", body: "b" }],
		["delete_note", { id }],
	];

	for (const [name, args] of calls) {
		it(`${name} returns a retryable error instead of throwing`, async () => {
			const result = await callTool(name, args);
			expect(result.isError).toBe(true);
			expect(result.content[0]?.text).toContain("try the same call again");
			expect(result.content[0]?.text).toContain("couldn't");
			// Internal details stay in the logs, not in what the model reads.
			expect(result.content[0]?.text).not.toContain("KV is unavailable");
			expect(notesChanged).toBe(0);
		});
	}

	it("list_notes treats a rejected cursor as a reason to start over", async () => {
		const result = await callTool("list_notes", { cursor: "expired-cursor" });
		expect(result.isError).toBe(true);
		expect(result.content[0]?.text).toContain("without a cursor");
	});
});
