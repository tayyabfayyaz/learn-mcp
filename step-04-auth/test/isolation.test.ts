import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import { type Connection, connect } from "./helpers/connect.ts";

// Step 04's two promises, tested through the real Worker with real tokens:
// one user can't see or change another user's notes, and only admins may list
// a company's members.
const PROTOCOL_VERSION = "2026-07-28";
let nextId = 1;

interface ToolResult {
	isError?: boolean;
	content: { type: string; text: string }[];
	structuredContent?: Record<string, unknown>;
}

async function callTool(
	who: Connection,
	name: string,
	args: Record<string, unknown> = {},
): Promise<ToolResult> {
	const response = await exports.default.fetch("http://localhost/mcp", {
		method: "POST",
		headers: {
			host: "localhost",
			authorization: `Bearer ${who.token}`,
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
	return ((await response.json()) as { result: ToolResult }).result;
}

describe("each user sees only their own notes", () => {
	let alice: Connection;
	let bob: Connection;
	let aliceNoteId = "";

	beforeAll(async () => {
		alice = await connect();
		bob = await connect();
		const created = await callTool(alice, "create_note", {
			title: "Alice's secret",
			body: "Only Alice may read this.",
		});
		aliceNoteId = (created.structuredContent as { note: { id: string } }).note.id;
	});

	it("stores the note under Alice's company and user prefix", async () => {
		const key = `org:${alice.orgId}:user:${alice.userId}:note:${aliceNoteId}`;
		expect(await env.NOTES.get(key)).not.toBeNull();
	});

	it("doesn't let Bob read Alice's note, even with its ID", async () => {
		const result = await callTool(bob, "get_note", { id: aliceNoteId });
		expect(result.isError).toBe(true);
		// The same answer as for an ID that never existed, so nothing leaks.
		expect(result.content[0]?.text).toContain(`No note has the ID ${aliceNoteId}`);
	});

	it("doesn't let Bob delete Alice's note", async () => {
		const result = await callTool(bob, "delete_note", { id: aliceNoteId });
		expect(result.isError).toBe(true);
		const stillThere = await callTool(alice, "get_note", { id: aliceNoteId });
		expect(stillThere.isError).not.toBe(true);
	});

	it("doesn't list Alice's note to Bob", async () => {
		const bobs = await callTool(bob, "list_notes", { limit: 50 });
		const ids = (bobs.structuredContent as { notes: { id: string }[] }).notes.map((n) => n.id);
		expect(ids).not.toContain(aliceNoteId);
		const alices = await callTool(alice, "list_notes", { limit: 50 });
		expect(
			(alices.structuredContent as { notes: { id: string }[] }).notes.map((n) => n.id),
		).toContain(aliceNoteId);
	});
});

describe("list_company_members is for admins only", () => {
	it("lists the company's members for an admin", async () => {
		// connect() signs up a new user, who is the admin of their personal company.
		const admin = await connect();
		const result = await callTool(admin, "list_company_members");
		expect(result.isError).not.toBe(true);
		const { members } = result.structuredContent as {
			members: { userId: string; email: string; role: string }[];
		};
		expect(members).toEqual([
			expect.objectContaining({ userId: admin.userId, email: admin.email, role: "admin" }),
		]);
	});

	it("refuses a member with a clear 403-style error", async () => {
		const member = await connect();
		// Demote them: the role is read from D1 on every request, so this applies at once.
		await env.AUTH_DB.prepare(
			"UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?",
		)
			.bind(member.userId, member.orgId)
			.run();
		const result = await callTool(member, "list_company_members");
		expect(result.isError).toBe(true);
		expect(result.content[0]?.text).toMatch(/^403 Forbidden: .*admins only/);
		expect(result.structuredContent).toBeUndefined();
	});
});
