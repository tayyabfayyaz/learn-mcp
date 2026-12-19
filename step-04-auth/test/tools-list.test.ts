import { exports } from "cloudflare:workers";
import { beforeAll, expect, it } from "vite-plus/test";
import { connect } from "./helpers/connect.ts";

const PROTOCOL_VERSION = "2026-07-28";

// /mcp needs a signed-in user from step 04 on, so every test file connects one first.
let token = "";
beforeAll(async () => {
	token = (await connect()).token;
});

// Resources (step 03) are not tools. Step 04 adds one tool, the admin-only
// list_company_members. It is listed for everyone; the role is checked when it runs.
// The bad "note" tool in src/tools/bad/ is for the design comparison only.
// This guards against registering it by mistake.
it("lists exactly the four notes tools and the admin tool", async () => {
	const response = await exports.default.fetch("http://localhost/mcp", {
		method: "POST",
		headers: {
			host: "localhost",
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			"mcp-protocol-version": PROTOCOL_VERSION,
			"mcp-method": "tools/list",
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/list",
			params: {
				_meta: {
					"io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
					"io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
					"io.modelcontextprotocol/clientCapabilities": {},
				},
			},
		}),
	});
	expect(response.status).toBe(200);
	const body = (await response.json()) as { result: { tools: { name: string }[] } };
	const names = body.result.tools.map((t) => t.name).sort();
	expect(names).toEqual([
		"create_note",
		"delete_note",
		"get_note",
		"list_company_members",
		"list_notes",
	]);
});
