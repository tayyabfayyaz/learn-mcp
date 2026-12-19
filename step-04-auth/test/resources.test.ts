import { exports } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import { connect } from "./helpers/connect.ts";
import { toAuthInfo } from "../src/auth/identity.ts";
import { createServer } from "../src/server.ts";

// Note resources, tested the way a client uses them: over MCP, through the real Worker.
const PROTOCOL_VERSION = "2026-07-28";

// /mcp needs a signed-in user from step 04 on, so every test file connects one first.
let token = "";
let userId = "";
let orgId = "";
beforeAll(async () => {
	({ token, userId, orgId } = await connect());
});
let nextId = 1;

function mcpRequest(method: string, params: Record<string, unknown>, name?: string): Request {
	return new Request("http://localhost/mcp", {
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
}

interface Reply<T> {
	result?: T;
	error?: { code: number; message: string; data?: { uri?: string } };
}

async function call<T>(method: string, params: Record<string, unknown>, name?: string) {
	const response = await exports.default.fetch(mcpRequest(method, params, name));
	expect(response.status, await response.clone().text()).toBe(200);
	return (await response.json()) as Reply<T>;
}

async function createNote(title: string, body: string): Promise<string> {
	const reply = await call<{ structuredContent: { note: { id: string } } }>(
		"tools/call",
		{ name: "create_note", arguments: { title, body } },
		"create_note",
	);
	return reply.result!.structuredContent.note.id;
}

describe("notes as resources", () => {
	it("advertises the note://{id} template", async () => {
		const reply = await call<{ resourceTemplates: { uriTemplate: string; mimeType?: string }[] }>(
			"resources/templates/list",
			{},
		);
		expect(reply.result?.resourceTemplates).toContainEqual(
			expect.objectContaining({ uriTemplate: "note://{id}", mimeType: "text/markdown" }),
		);
	});

	it("lists a new note and reads its text back", async () => {
		const id = await createNote("Resource note", "Karachi order: 40 boxes.");

		const list = await call<{ resources: { uri: string; name: string }[] }>("resources/list", {});
		expect(list.result?.resources).toContainEqual(
			expect.objectContaining({ uri: `note://${id}`, name: "Resource note" }),
		);

		const read = await call<{ contents: { uri: string; mimeType: string; text: string }[] }>(
			"resources/read",
			{ uri: `note://${id}` },
			`note://${id}`,
		);
		expect(read.result?.contents).toEqual([
			{
				uri: `note://${id}`,
				mimeType: "text/markdown",
				text: "# Resource note\n\nKarachi order: 40 boxes.",
			},
		]);
	});

	it("gives the same not-found error for a missing note and a made-up ID", async () => {
		for (const uri of [`note://${crypto.randomUUID()}`, "note://not-a-real-id"]) {
			const reply = await call("resources/read", { uri }, uri);
			expect(reply.result).toBeUndefined();
			expect(reply.error?.data?.uri).toBe(uri);
			expect(reply.error?.message).toContain("No note exists");
		}
	});

	it("stops listing a note once it is deleted", async () => {
		const id = await createNote("Short-lived", "gone soon");
		await call("tools/call", { name: "delete_note", arguments: { id } }, "delete_note");
		const list = await call<{ resources: { uri: string }[] }>("resources/list", {});
		expect(list.result?.resources.map((r) => r.uri)).not.toContain(`note://${id}`);
	});
});

describe("list-changed notifications", () => {
	// This test builds its own handler around the real createServer, as index.ts does,
	// and calls it directly. Going through exports.default would put the listen stream
	// and the create call in two request contexts of the test runner, and Workers
	// won't let one request's code read another request's stream. npm run dev has no
	// such limit for real clients, which is how the curl check against it works.
	const handler = createMcpHandler(() =>
		createServer({ onNotesChanged: () => handler.notify.resourcesChanged() }),
	);
	// Called directly, the handler skips index.ts, so pass the identity it would have added.
	const authInfo = () =>
		toAuthInfo(token, { azp: "client" }, "https://example.com/mcp", {
			userId,
			orgId,
			role: "admin",
		});

	it("reaches an open subscriptions/listen stream when a note is created", async () => {
		const listen = await handler.fetch(
			mcpRequest("subscriptions/listen", { notifications: { resourcesListChanged: true } }),
			{ authInfo: authInfo() },
		);
		expect(listen.status).toBe(200);
		expect(listen.headers.get("content-type")).toContain("text/event-stream");
		const reader = listen.body!.pipeThrough(new TextDecoderStream()).getReader();

		// Reads the stream until `text` shows up, or fails after two seconds.
		let seen = "";
		async function waitFor(text: string): Promise<void> {
			const deadline = Date.now() + 2000;
			while (!seen.includes(text)) {
				const chunk = await Promise.race([
					reader.read(),
					new Promise<never>((_, reject) =>
						setTimeout(
							() => reject(new Error(`timed out waiting for ${text}`)),
							deadline - Date.now(),
						),
					),
				]);
				if (chunk.done) throw new Error(`stream ended before ${text}`);
				seen += chunk.value;
			}
		}

		await waitFor("notifications/subscriptions/acknowledged");
		expect(seen).not.toContain("list_changed");

		const created = await handler.fetch(
			mcpRequest(
				"tools/call",
				{ name: "create_note", arguments: { title: "Notify me", body: "list should change" } },
				"create_note",
			),
			{ authInfo: authInfo() },
		);
		expect(created.status).toBe(200);
		await waitFor("notifications/resources/list_changed");
		await reader.cancel();
	});
});
